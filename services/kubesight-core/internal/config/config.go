package config

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var (
	hostIDPattern     = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`)
	sourceTypePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,31}$`)
	tokenIDPattern    = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`)
	sha256HexPattern  = regexp.MustCompile(`^[0-9a-fA-F]{64}$`)
)

const (
	MinPlaintextTokenLen = 16
)

// TokenSpec defines a single ingest token binding to a host_id and source_type policy.
type TokenSpec struct {
	ID                 string   `json:"id"`
	Token              string   `json:"token,omitempty"`
	TokenSHA256        string   `json:"token_sha256,omitempty"`
	HostID             string   `json:"host_id"`
	DefaultSourceType  string   `json:"default_source_type"`
	AllowedSourceTypes []string `json:"allowed_source_types,omitempty"`
	RateLimitRPS       float64  `json:"rate_limit_rps,omitempty"`
	RateLimitBurst     int      `json:"rate_limit_burst,omitempty"`
}

// Config holds all runtime settings for kubesight-core.
type Config struct {
	ListenAddr string

	VictoriaLogsURL     string
	IngestUpstreamTime  time.Duration
	QueryTimeout        time.Duration
	MaxQueryLimit       int
	MaxQueryRange       time.Duration
	ReadHeaderTimeout   time.Duration
	ReadTimeout         time.Duration
	WriteTimeout        time.Duration
	IdleTimeout         time.Duration
	ShutdownGracePeriod time.Duration

	MaxIngestBodyBytes   int64
	MaxIngestBatchEvents int
	IngestRateLimitRPS   float64
	IngestRateLimitBurst int
	IngestIPRateLimitRPS float64
	IngestIPRateBurst    int
	RateLimitMaxKeys     int
	RateLimitIdleTTL     time.Duration
	TrustProxyHeaders    bool

	ExtraStaticPrefixes []string
	ExtraPollPaths      []string
	ExtraPollPrefixes   []string

	LogLevel string
	Tokens   []TokenSpec
}

// DefaultConfig returns safe production defaults (Tokens must still be provided).
func DefaultConfig() Config {
	return Config{
		ListenAddr:           ":8090",
		VictoriaLogsURL:      "http://victorialogs.kagent.svc.cluster.local:9428",
		IngestUpstreamTime:   10 * time.Second,
		QueryTimeout:         15 * time.Second,
		MaxQueryLimit:        1000,
		MaxQueryRange:        30 * 24 * time.Hour,
		ReadHeaderTimeout:    5 * time.Second,
		ReadTimeout:          30 * time.Second,
		WriteTimeout:         30 * time.Second,
		IdleTimeout:          120 * time.Second,
		ShutdownGracePeriod:  10 * time.Second,
		MaxIngestBodyBytes:   4 << 20, // 4 MiB
		MaxIngestBatchEvents: 2000,
		IngestRateLimitRPS:   50,
		IngestRateLimitBurst: 150,
		IngestIPRateLimitRPS: 100,
		IngestIPRateBurst:    300,
		RateLimitMaxKeys:     10000,
		RateLimitIdleTTL:     10 * time.Minute,
		TrustProxyHeaders:    true,
		LogLevel:             "info",
	}
}

// LoadFromEnv loads configuration from environment variables and validates it strictly.
func LoadFromEnv() (Config, error) {
	cfg := DefaultConfig()

	if v := strings.TrimSpace(os.Getenv("KUBESIGHT_CORE_LISTEN_ADDR")); v != "" {
		cfg.ListenAddr = v
	}
	if v := strings.TrimSpace(os.Getenv("KUBESIGHT_CORE_VLOGS_URL")); v != "" {
		cfg.VictoriaLogsURL = v
	}
	if v := strings.TrimSpace(os.Getenv("KUBESIGHT_CORE_LOG_LEVEL")); v != "" {
		cfg.LogLevel = strings.ToLower(v)
	}

	var err error
	if cfg.IngestUpstreamTime, err = parseEnvDuration("KUBESIGHT_CORE_INGEST_TIMEOUT", cfg.IngestUpstreamTime); err != nil {
		return Config{}, err
	}
	if cfg.QueryTimeout, err = parseEnvDuration("KUBESIGHT_CORE_QUERY_TIMEOUT", cfg.QueryTimeout); err != nil {
		return Config{}, err
	}
	if cfg.MaxQueryRange, err = parseEnvDuration("KUBESIGHT_CORE_MAX_QUERY_RANGE", cfg.MaxQueryRange); err != nil {
		return Config{}, err
	}
	if cfg.MaxQueryLimit, err = parseEnvInt("KUBESIGHT_CORE_MAX_QUERY_LIMIT", cfg.MaxQueryLimit); err != nil {
		return Config{}, err
	}
	if cfg.MaxIngestBodyBytes, err = parseEnvInt64("KUBESIGHT_CORE_MAX_INGEST_BYTES", cfg.MaxIngestBodyBytes); err != nil {
		return Config{}, err
	}
	if cfg.MaxIngestBatchEvents, err = parseEnvInt("KUBESIGHT_CORE_MAX_INGEST_BATCH", cfg.MaxIngestBatchEvents); err != nil {
		return Config{}, err
	}
	if cfg.IngestRateLimitRPS, err = parseEnvFloat("KUBESIGHT_CORE_INGEST_RPS", cfg.IngestRateLimitRPS); err != nil {
		return Config{}, err
	}
	if cfg.IngestRateLimitBurst, err = parseEnvInt("KUBESIGHT_CORE_INGEST_BURST", cfg.IngestRateLimitBurst); err != nil {
		return Config{}, err
	}
	if cfg.IngestIPRateLimitRPS, err = parseEnvFloat("KUBESIGHT_CORE_INGEST_IP_RPS", cfg.IngestIPRateLimitRPS); err != nil {
		return Config{}, err
	}
	if cfg.IngestIPRateBurst, err = parseEnvInt("KUBESIGHT_CORE_INGEST_IP_BURST", cfg.IngestIPRateBurst); err != nil {
		return Config{}, err
	}
	if cfg.TrustProxyHeaders, err = parseEnvBool("KUBESIGHT_CORE_TRUST_PROXY", cfg.TrustProxyHeaders); err != nil {
		return Config{}, err
	}

	cfg.ExtraStaticPrefixes = splitCSV(os.Getenv("KUBESIGHT_CORE_EXTRA_STATIC_PREFIXES"))
	cfg.ExtraPollPaths = splitCSV(os.Getenv("KUBESIGHT_CORE_EXTRA_POLL_PATHS"))
	cfg.ExtraPollPrefixes = splitCSV(os.Getenv("KUBESIGHT_CORE_EXTRA_POLL_PREFIXES"))

	tokensFile := strings.TrimSpace(os.Getenv("KUBESIGHT_CORE_TOKENS_FILE"))
	tokensJSON := strings.TrimSpace(os.Getenv("KUBESIGHT_CORE_TOKENS_JSON"))

	var rawTokens []byte
	switch {
	case tokensFile != "" && tokensJSON != "":
		return Config{}, errors.New("specify only one of KUBESIGHT_CORE_TOKENS_FILE or KUBESIGHT_CORE_TOKENS_JSON")
	case tokensFile != "":
		rawTokens, err = os.ReadFile(tokensFile)
		if err != nil {
			return Config{}, fmt.Errorf("read KUBESIGHT_CORE_TOKENS_FILE %q: %w", tokensFile, err)
		}
	case tokensJSON != "":
		rawTokens = []byte(tokensJSON)
	}

	if len(rawTokens) > 0 {
		tokens, err := ParseTokensJSON(rawTokens)
		if err != nil {
			return Config{}, err
		}
		cfg.Tokens = tokens
	}

	if err := cfg.Validate(); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// ParseTokensJSON parses a JSON array of TokenSpec objects (strictly disallowing unknown fields and trailing data).
func ParseTokensJSON(raw []byte) ([]TokenSpec, error) {
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	var specs []TokenSpec
	if err := dec.Decode(&specs); err != nil {
		return nil, fmt.Errorf("parse ingest tokens json: %w", err)
	}
	var extra any
	if err := dec.Decode(&extra); !errors.Is(err, io.EOF) {
		return nil, errors.New("parse ingest tokens json: unexpected trailing data after token array")
	}
	return specs, nil
}

// Validate checks all configuration invariants in fail-closed mode.
func (c *Config) Validate() error {
	if strings.TrimSpace(c.ListenAddr) == "" {
		return errors.New("listen address must not be empty")
	}

	u, err := url.Parse(strings.TrimSpace(c.VictoriaLogsURL))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return fmt.Errorf("invalid VictoriaLogs URL %q: must be http(s)://host[:port]", c.VictoriaLogsURL)
	}
	c.VictoriaLogsURL = strings.TrimRight(u.String(), "/")

	if c.IngestUpstreamTime <= 0 || c.IngestUpstreamTime > 2*time.Minute {
		return fmt.Errorf("ingest upstream timeout out of range: %v", c.IngestUpstreamTime)
	}
	if c.QueryTimeout <= 0 || c.QueryTimeout > 2*time.Minute {
		return fmt.Errorf("query timeout out of range: %v", c.QueryTimeout)
	}
	if c.MaxQueryLimit <= 0 || c.MaxQueryLimit > 10000 {
		return fmt.Errorf("max query limit out of range (1..10000): %d", c.MaxQueryLimit)
	}
	if c.MaxQueryRange <= 0 || c.MaxQueryRange > 365*24*time.Hour {
		return fmt.Errorf("max query range out of range: %v", c.MaxQueryRange)
	}
	if c.MaxIngestBodyBytes < 1024 || c.MaxIngestBodyBytes > 64<<20 {
		return fmt.Errorf("max ingest body bytes out of range (1KiB..64MiB): %d", c.MaxIngestBodyBytes)
	}
	if c.MaxIngestBatchEvents < 1 || c.MaxIngestBatchEvents > 50000 {
		return fmt.Errorf("max ingest batch events out of range (1..50000): %d", c.MaxIngestBatchEvents)
	}
	if !isPositiveFinite(c.IngestRateLimitRPS) || c.IngestRateLimitBurst < 1 {
		return errors.New("ingest token rate limit RPS and burst must be positive finite numbers")
	}
	if !isPositiveFinite(c.IngestIPRateLimitRPS) || c.IngestIPRateBurst < 1 {
		return errors.New("ingest IP rate limit RPS and burst must be positive finite numbers")
	}
	if c.RateLimitMaxKeys < 16 {
		return errors.New("rate limit max keys must be >= 16")
	}
	if c.RateLimitIdleTTL <= 0 {
		return errors.New("rate limit idle TTL must be positive")
	}
	switch c.LogLevel {
	case "", "debug", "info", "warn", "error":
		if c.LogLevel == "" {
			c.LogLevel = "info"
		}
	default:
		return fmt.Errorf("invalid log level %q (expected debug, info, warn, or error)", c.LogLevel)
	}

	if len(c.Tokens) == 0 {
		return errors.New("fail-closed: at least one ingest token must be configured")
	}

	seenIDs := make(map[string]struct{}, len(c.Tokens))
	seenHashes := make(map[[32]byte]struct{}, len(c.Tokens))

	for i := range c.Tokens {
		t := &c.Tokens[i]
		t.ID = strings.TrimSpace(t.ID)
		t.HostID = strings.TrimSpace(t.HostID)
		t.DefaultSourceType = strings.ToLower(strings.TrimSpace(t.DefaultSourceType))
		t.Token = strings.TrimSpace(t.Token)
		t.TokenSHA256 = strings.ToLower(strings.TrimSpace(t.TokenSHA256))

		if !hostIDPattern.MatchString(t.HostID) {
			return fmt.Errorf("token[%d]: invalid host_id %q", i, t.HostID)
		}
		if !sourceTypePattern.MatchString(t.DefaultSourceType) {
			return fmt.Errorf("token[%d]: invalid default_source_type %q", i, t.DefaultSourceType)
		}
		if t.Token == "" && t.TokenSHA256 == "" {
			return fmt.Errorf("token[%d] (host_id=%s): either token or token_sha256 is required", i, t.HostID)
		}
		if t.Token != "" && t.TokenSHA256 != "" {
			return fmt.Errorf("token[%d] (host_id=%s): specify only one of token or token_sha256", i, t.HostID)
		}

		var digest [32]byte
		if t.Token != "" {
			if len(t.Token) < MinPlaintextTokenLen {
				return fmt.Errorf("token[%d] (host_id=%s): plaintext token length must be >= %d", i, t.HostID, MinPlaintextTokenLen)
			}
			digest = sha256.Sum256([]byte(t.Token))
		} else {
			if !sha256HexPattern.MatchString(t.TokenSHA256) {
				return fmt.Errorf("token[%d] (host_id=%s): token_sha256 must be 64 hex chars", i, t.HostID)
			}
			b, err := hex.DecodeString(t.TokenSHA256)
			if err != nil || len(b) != 32 {
				return fmt.Errorf("token[%d] (host_id=%s): invalid token_sha256 hex", i, t.HostID)
			}
			copy(digest[:], b)
		}

		if t.ID == "" {
			t.ID = fmt.Sprintf("%s-%x", t.HostID, digest[:4])
		}
		if !tokenIDPattern.MatchString(t.ID) {
			return fmt.Errorf("token[%d]: invalid id %q", i, t.ID)
		}
		if _, dup := seenIDs[t.ID]; dup {
			return fmt.Errorf("duplicate token id %q", t.ID)
		}
		seenIDs[t.ID] = struct{}{}

		if _, dup := seenHashes[digest]; dup {
			return fmt.Errorf("duplicate token secret detected for id %q", t.ID)
		}
		seenHashes[digest] = struct{}{}

		if len(t.AllowedSourceTypes) > 0 {
			cleaned := make([]string, 0, len(t.AllowedSourceTypes)+1)
			seenST := make(map[string]struct{}, len(t.AllowedSourceTypes)+1)
			hasDefault := false
			for _, st := range t.AllowedSourceTypes {
				st = strings.ToLower(strings.TrimSpace(st))
				if !sourceTypePattern.MatchString(st) {
					return fmt.Errorf("token[%d] (%s): invalid allowed_source_types entry %q", i, t.ID, st)
				}
				if _, ok := seenST[st]; !ok {
					seenST[st] = struct{}{}
					cleaned = append(cleaned, st)
				}
				if st == t.DefaultSourceType {
					hasDefault = true
				}
			}
			if !hasDefault {
				cleaned = append(cleaned, t.DefaultSourceType)
			}
			t.AllowedSourceTypes = cleaned
		}

		if math.IsNaN(t.RateLimitRPS) || math.IsInf(t.RateLimitRPS, 0) || t.RateLimitRPS < 0 || t.RateLimitBurst < 0 {
			return fmt.Errorf("token[%d] (%s): rate limit values must be non-negative finite numbers", i, t.ID)
		}
		if t.RateLimitRPS > 0 && t.RateLimitBurst == 0 {
			t.RateLimitBurst = max(1, int(math.Min(t.RateLimitRPS*3, 1_000_000)))
		}
	}

	return nil
}

func isPositiveFinite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0) && v > 0
}

func parseEnvDuration(key string, fallback time.Duration) (time.Duration, error) {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback, nil
	}
	d, err := time.ParseDuration(v)
	if err != nil {
		return 0, fmt.Errorf("invalid duration %s=%q: %w", key, v, err)
	}
	return d, nil
}

func parseEnvInt(key string, fallback int) (int, error) {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback, nil
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return 0, fmt.Errorf("invalid int %s=%q: %w", key, v, err)
	}
	return n, nil
}

func parseEnvInt64(key string, fallback int64) (int64, error) {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback, nil
	}
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil {
		return 0, fmt.Errorf("invalid int64 %s=%q: %w", key, v, err)
	}
	return n, nil
}

func parseEnvFloat(key string, fallback float64) (float64, error) {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback, nil
	}
	f, err := strconv.ParseFloat(v, 64)
	if err != nil {
		return 0, fmt.Errorf("invalid float %s=%q: %w", key, v, err)
	}
	return f, nil
}

func parseEnvBool(key string, fallback bool) (bool, error) {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback, nil
	}
	b, err := strconv.ParseBool(v)
	if err != nil {
		return false, fmt.Errorf("invalid bool %s=%q: %w", key, v, err)
	}
	return b, nil
}

func splitCSV(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p != "" {
			out = append(out, p)
		}
	}
	return out
}
