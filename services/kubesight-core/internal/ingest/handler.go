package ingest

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/lly-1122/kubesight/services/kubesight-core/internal/schema"
	"github.com/lly-1122/kubesight/services/kubesight-core/internal/security"
	"github.com/lly-1122/kubesight/services/kubesight-core/internal/vlogs"
)

// LogWriter abstracts VictoriaLogs log ingestion for testability.
type LogWriter interface {
	Ingest(ctx context.Context, events []schema.LogEvent) error
}

// Options configures Handler security and payload limits.
type Options struct {
	MaxBodyBytes      int64
	MaxBatchEvents    int
	TrustProxyHeaders bool
	UpstreamTimeout   time.Duration
}

// Handler implements POST /ingest/v1/logs with strict auth, dual rate limiting,
// zip-bomb protection, schema normalization, and mandatory host_id/source_type enforcement.
type Handler struct {
	auth            *security.TokenAuthenticator
	tokenLimiter    *security.KeyedRateLimiter
	ipLimiter       *security.KeyedRateLimiter
	noiseClassifier *schema.NoiseClassifier
	writer          LogWriter
	logger          *slog.Logger
	opts            Options
	nowFn           func() time.Time
}

// NewHandler creates an ingest HTTP handler.
func NewHandler(
	auth *security.TokenAuthenticator,
	tokenLimiter *security.KeyedRateLimiter,
	ipLimiter *security.KeyedRateLimiter,
	noiseClassifier *schema.NoiseClassifier,
	writer LogWriter,
	logger *slog.Logger,
	opts Options,
) *Handler {
	if opts.MaxBodyBytes <= 0 {
		opts.MaxBodyBytes = 4 << 20
	}
	if opts.MaxBatchEvents <= 0 {
		opts.MaxBatchEvents = 2000
	}
	if opts.UpstreamTimeout <= 0 {
		opts.UpstreamTimeout = 10 * time.Second
	}
	if logger == nil {
		logger = slog.Default()
	}
	if noiseClassifier == nil {
		noiseClassifier = schema.NewNoiseClassifier(schema.NoiseConfig{})
	}
	return &Handler{
		auth:            auth,
		tokenLimiter:    tokenLimiter,
		ipLimiter:       ipLimiter,
		noiseClassifier: noiseClassifier,
		writer:          writer,
		logger:          logger,
		opts:            opts,
		nowFn:           time.Now,
	}
}

// WithClock overrides the clock used for fallback timestamps (for deterministic tests).
func (h *Handler) WithClock(fn func() time.Time) *Handler {
	if fn != nil {
		h.nowFn = fn
	}
	return h
}

// ServeHTTP handles POST /ingest/v1/logs.
func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	started := time.Now()

	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeJSONError(w, http.StatusMethodNotAllowed, "method_not_allowed", "only POST is supported on /ingest/v1/logs")
		return
	}

	// 1. IP-dimension rate limit first (defends against unauthenticated flood / CPU DoS).
	clientIP := security.ExtractClientIP(r, h.opts.TrustProxyHeaders)
	if h.ipLimiter != nil {
		dec := h.ipLimiter.Allow("ip:" + clientIP)
		if !dec.Allowed {
			writeRateLimited(w, dec, "ip")
			return
		}
	}

	// 2. Constant-time ingest token authentication (fail-closed).
	principal, err := h.auth.AuthenticateRequest(r)
	if err != nil {
		w.Header().Set("WWW-Authenticate", `Bearer realm="kubesight-ingest"`)
		if errors.Is(err, security.ErrMissingToken) {
			writeJSONError(w, http.StatusUnauthorized, "missing_token", "Authorization Bearer or X-Ingest-Token header is required")
			return
		}
		h.logger.Warn("ingest authentication failed", "client_ip", clientIP)
		writeJSONError(w, http.StatusUnauthorized, "invalid_token", "invalid ingest token")
		return
	}

	// 3. Token-dimension rate limit (honors optional per-token custom RPS/burst).
	if h.tokenLimiter != nil {
		dec := h.tokenLimiter.AllowWithLimit("token:"+principal.TokenID, principal.RateLimitRPS, principal.RateLimitBurst)
		w.Header().Set("X-RateLimit-Limit", strconv.Itoa(dec.Limit))
		w.Header().Set("X-RateLimit-Remaining", strconv.Itoa(dec.Remaining))
		if !dec.Allowed {
			h.logger.Warn("ingest token rate limit exceeded", "token_id", principal.TokenID, "host_id", principal.HostID, "client_ip", clientIP)
			writeRateLimited(w, dec, "token")
			return
		}
	}

	// 4. Read and optionally decompress payload with strict size cap (anti zip-bomb).
	payload, status, code, msg := h.readBoundedPayload(r)
	if status != 0 {
		writeJSONError(w, status, code, msg)
		return
	}

	// 5. Parse JSON array / NDJSON / single JSON object up to MaxBatchEvents.
	rawEvents, status, code, msg := h.parseRawEvents(payload)
	if status != 0 {
		writeJSONError(w, status, code, msg)
		return
	}

	// 6. Enforce host_id & source_type policy, normalize schema, classify noise.
	now := h.nowFn().UTC()
	events := make([]schema.LogEvent, 0, len(rawEvents))
	sourceTypesSeen := make([]string, 0, 2)

	for i, raw := range rawEvents {
		reqST := ""
		if v, ok := raw["source_type"]; ok && v != nil {
			s, isStr := v.(string)
			if !isStr {
				writeJSONError(w, http.StatusBadRequest, "invalid_source_type", fmt.Sprintf("event[%d]: source_type must be a string", i))
				return
			}
			reqST = s
		}
		resolvedST, err := principal.ResolveSourceType(reqST)
		if err != nil {
			h.logger.Warn("ingest source_type rejected",
				"token_id", principal.TokenID,
				"host_id", principal.HostID,
				"requested_source_type", reqST,
				"event_index", i,
			)
			writeJSONError(w, http.StatusForbidden, "source_type_forbidden", fmt.Sprintf("event[%d]: %v", i, err))
			return
		}
		if !slices.Contains(sourceTypesSeen, resolvedST) {
			sourceTypesSeen = append(sourceTypesSeen, resolvedST)
		}

		// Security boundary: principal.HostID and resolvedST ALWAYS overwrite raw values.
		ev := schema.NormalizeRawEvent(raw, principal.HostID, resolvedST, now, h.noiseClassifier)
		events = append(events, ev)
	}

	// 7. Forward normalized NDJSON batch to internal VictoriaLogs.
	ctx, cancel := context.WithTimeout(r.Context(), h.opts.UpstreamTimeout)
	defer cancel()

	if err := h.writer.Ingest(ctx, events); err != nil {
		upstreamStatus := 0
		if ue, ok := vlogs.IsUpstreamError(err); ok {
			upstreamStatus = ue.StatusCode
		}
		h.logger.Error("victorialogs ingest forward failed",
			"token_id", principal.TokenID,
			"host_id", principal.HostID,
			"batch_size", len(events),
			"upstream_status", upstreamStatus,
			"error", err,
		)
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
			writeJSONError(w, http.StatusServiceUnavailable, "upstream_timeout", "log storage timed out")
			return
		}
		writeJSONError(w, http.StatusBadGateway, "upstream_error", "failed to forward logs to storage backend")
		return
	}

	durationMS := math.Round(float64(time.Since(started).Microseconds())/10.0) / 100.0
	writeJSON(w, http.StatusAccepted, map[string]any{
		"status":       "accepted",
		"ingested":     len(events),
		"host_id":      principal.HostID,
		"source_types": sourceTypesSeen,
		"duration_ms":  durationMS,
	})
}

func (h *Handler) readBoundedPayload(r *http.Request) ([]byte, int, string, string) {
	if r.Body == nil {
		return nil, http.StatusBadRequest, "empty_body", "request body is required"
	}
	if r.ContentLength > h.opts.MaxBodyBytes {
		return nil, http.StatusRequestEntityTooLarge, "payload_too_large", fmt.Sprintf("request body exceeds limit of %d bytes", h.opts.MaxBodyBytes)
	}

	enc := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Encoding")))
	if enc != "" && enc != "identity" && enc != "gzip" {
		return nil, http.StatusUnsupportedMediaType, "unsupported_encoding", fmt.Sprintf("unsupported Content-Encoding %q (supported: identity, gzip)", enc)
	}

	rawLimited := io.LimitReader(r.Body, h.opts.MaxBodyBytes+1)
	var reader io.Reader = rawLimited

	if enc == "gzip" {
		gz, err := gzip.NewReader(rawLimited)
		if err != nil {
			return nil, http.StatusBadRequest, "invalid_gzip", "invalid gzip request body"
		}
		defer gz.Close()
		// Enforce decompressed limit separately to prevent gzip zip-bombs.
		reader = io.LimitReader(gz, h.opts.MaxBodyBytes+1)
	}

	data, err := io.ReadAll(reader)
	if err != nil {
		return nil, http.StatusBadRequest, "read_error", "failed to read request body"
	}
	if int64(len(data)) > h.opts.MaxBodyBytes {
		return nil, http.StatusRequestEntityTooLarge, "payload_too_large", fmt.Sprintf("payload exceeds maximum size of %d bytes", h.opts.MaxBodyBytes)
	}
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 {
		return nil, http.StatusBadRequest, "empty_body", "ingest payload must contain at least one log event"
	}
	return trimmed, 0, "", ""
}

func (h *Handler) parseRawEvents(payload []byte) ([]map[string]any, int, string, string) {
	switch payload[0] {
	case '[':
		dec := json.NewDecoder(bytes.NewReader(payload))
		dec.UseNumber()

		tok, err := dec.Token()
		if err != nil || tok != json.Delim('[') {
			return nil, http.StatusBadRequest, "invalid_json", "malformed JSON array"
		}

		events := make([]map[string]any, 0, 32)
		for dec.More() {
			if len(events) >= h.opts.MaxBatchEvents {
				return nil, http.StatusRequestEntityTooLarge, "batch_too_large", fmt.Sprintf("batch exceeds maximum of %d events", h.opts.MaxBatchEvents)
			}
			var obj map[string]any
			if err := dec.Decode(&obj); err != nil {
				return nil, http.StatusBadRequest, "invalid_json", fmt.Sprintf("invalid JSON object at index %d", len(events))
			}
			if obj == nil {
				return nil, http.StatusBadRequest, "invalid_event", fmt.Sprintf("event[%d] must be a JSON object, not null", len(events))
			}
			events = append(events, obj)
		}
		// Consume closing ']'.
		if _, err := dec.Token(); err != nil {
			return nil, http.StatusBadRequest, "invalid_json", "unterminated JSON array"
		}
		// Reject trailing garbage after ']'.
		if err := ensureEOF(dec); err != nil {
			return nil, http.StatusBadRequest, "invalid_json", "unexpected trailing data after JSON array"
		}
		if len(events) == 0 {
			return nil, http.StatusBadRequest, "empty_batch", "ingest batch must contain at least one event"
		}
		return events, 0, "", ""

	case '{':
		// Handles BOTH a single JSON object and NDJSON streams cleanly.
		dec := json.NewDecoder(bytes.NewReader(payload))
		dec.UseNumber()

		events := make([]map[string]any, 0, 32)
		for {
			var obj map[string]any
			err := dec.Decode(&obj)
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				return nil, http.StatusBadRequest, "invalid_json", fmt.Sprintf("invalid NDJSON/JSON object at event %d", len(events))
			}
			if obj == nil {
				return nil, http.StatusBadRequest, "invalid_event", fmt.Sprintf("event[%d] must be a JSON object, not null", len(events))
			}
			if len(events) >= h.opts.MaxBatchEvents {
				return nil, http.StatusRequestEntityTooLarge, "batch_too_large", fmt.Sprintf("batch exceeds maximum of %d events", h.opts.MaxBatchEvents)
			}
			events = append(events, obj)
		}
		if len(events) == 0 {
			return nil, http.StatusBadRequest, "empty_batch", "ingest payload must contain at least one event"
		}
		return events, 0, "", ""

	default:
		return nil, http.StatusBadRequest, "invalid_json", "ingest payload must be a JSON object, NDJSON, or JSON array"
	}
}

func ensureEOF(dec *json.Decoder) error {
	var extra any
	err := dec.Decode(&extra)
	if errors.Is(err, io.EOF) {
		return nil
	}
	if err != nil {
		return err
	}
	return errors.New("trailing token")
}

func writeRateLimited(w http.ResponseWriter, dec security.RateLimitDecision, scope string) {
	retrySec := int(math.Ceil(dec.RetryAfter.Seconds()))
	if retrySec < 1 {
		retrySec = 1
	}
	w.Header().Set("Retry-After", strconv.Itoa(retrySec))
	w.Header().Set("X-RateLimit-Remaining", "0")
	writeJSONError(w, http.StatusTooManyRequests, "rate_limited", fmt.Sprintf("ingest %s rate limit exceeded; retry after %ds", scope, retrySec))
}

func writeJSONError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{
		"error": map[string]string{
			"code":    code,
			"message": message,
		},
	})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(payload)
}
