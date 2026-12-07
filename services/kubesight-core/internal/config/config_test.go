package config

import (
	"crypto/sha256"
	"encoding/hex"
	"math"
	"os"
	"path/filepath"
	"testing"
)

func TestValidateFailClosedWithoutTokens(t *testing.T) {
	cfg := DefaultConfig()
	if err := cfg.Validate(); err == nil {
		t.Fatal("expected fail-closed error when no ingest tokens are configured")
	}
}

func TestValidateTokenRules(t *testing.T) {
	sum := sha256.Sum256([]byte("super-secret-ingest-token-123456"))
	sumHex := hex.EncodeToString(sum[:])

	tests := []struct {
		name    string
		tokens  []TokenSpec
		wantErr bool
	}{
		{
			name: "valid plaintext token",
			tokens: []TokenSpec{{
				ID:                "k3s-nginx",
				Token:             "super-secret-ingest-token-123456",
				HostID:            "k3s-master-01",
				DefaultSourceType: "nginx_access",
			}},
			wantErr: false,
		},
		{
			name: "valid sha256 token with allowed sources",
			tokens: []TokenSpec{{
				TokenSHA256:        sumHex,
				HostID:             "edge-hk-01",
				DefaultSourceType:  "nginx_access",
				AllowedSourceTypes: []string{"nginx_error"},
			}},
			wantErr: false,
		},
		{
			name: "weak plaintext token rejected",
			tokens: []TokenSpec{{
				Token:             "short-token",
				HostID:            "k3s-master-01",
				DefaultSourceType: "nginx_access",
			}},
			wantErr: true,
		},
		{
			name: "both token and sha256 rejected",
			tokens: []TokenSpec{{
				Token:             "super-secret-ingest-token-123456",
				TokenSHA256:       sumHex,
				HostID:            "k3s-master-01",
				DefaultSourceType: "nginx_access",
			}},
			wantErr: true,
		},
		{
			name: "invalid host_id rejected",
			tokens: []TokenSpec{{
				Token:             "super-secret-ingest-token-123456",
				HostID:            "bad host id!",
				DefaultSourceType: "nginx_access",
			}},
			wantErr: true,
		},
		{
			name: "duplicate secret rejected",
			tokens: []TokenSpec{
				{
					ID:                "tok-a",
					Token:             "super-secret-ingest-token-123456",
					HostID:            "host-a",
					DefaultSourceType: "nginx_access",
				},
				{
					ID:                "tok-b",
					TokenSHA256:       sumHex,
					HostID:            "host-b",
					DefaultSourceType: "nginx_access",
				},
			},
			wantErr: true,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			cfg := DefaultConfig()
			cfg.Tokens = tc.tokens
			err := cfg.Validate()
			if tc.wantErr && err == nil {
				t.Fatalf("expected error, got nil")
			}
			if !tc.wantErr && err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if !tc.wantErr && len(cfg.Tokens[0].AllowedSourceTypes) > 0 {
				foundDefault := false
				for _, st := range cfg.Tokens[0].AllowedSourceTypes {
					if st == cfg.Tokens[0].DefaultSourceType {
						foundDefault = true
					}
				}
				if !foundDefault {
					t.Fatalf("expected default_source_type to be included in allowed_source_types")
				}
			}
		})
	}
}

func TestLoadFromEnvWithTokensFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "tokens.json")
	content := `[{"id":"node1","token":"secret-token-value-for-testing-01","host_id":"k3s-01","default_source_type":"nginx_access"}]`
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatalf("write temp tokens file: %v", err)
	}

	t.Setenv("KUBESIGHT_CORE_TOKENS_FILE", path)
	t.Setenv("KUBESIGHT_CORE_TOKENS_JSON", "")
	t.Setenv("KUBESIGHT_CORE_VLOGS_URL", "http://127.0.0.1:9428/")
	t.Setenv("KUBESIGHT_CORE_MAX_QUERY_LIMIT", "500")

	cfg, err := LoadFromEnv()
	if err != nil {
		t.Fatalf("LoadFromEnv failed: %v", err)
	}
	if cfg.VictoriaLogsURL != "http://127.0.0.1:9428" {
		t.Fatalf("expected trimmed URL, got %q", cfg.VictoriaLogsURL)
	}
	if cfg.MaxQueryLimit != 500 {
		t.Fatalf("expected MaxQueryLimit=500, got %d", cfg.MaxQueryLimit)
	}
	if len(cfg.Tokens) != 1 || cfg.Tokens[0].HostID != "k3s-01" {
		t.Fatalf("unexpected tokens loaded: %+v", cfg.Tokens)
	}

	// Setting both TOKENS_FILE and TOKENS_JSON must fail closed.
	t.Setenv("KUBESIGHT_CORE_TOKENS_JSON", content)
	if _, err := LoadFromEnv(); err == nil {
		t.Fatal("expected error when both TOKENS_FILE and TOKENS_JSON are set")
	}
}

func TestValidateRejectsNaNInfLogLevelAndTrailingJSON(t *testing.T) {
	// Trailing tokens after JSON array must be rejected.
	if _, err := ParseTokensJSON([]byte(`[{"token":"secret-token-value-for-testing-01","host_id":"k3s-01","default_source_type":"nginx_access"}]["extra"]`)); err == nil {
		t.Fatal("expected error on trailing JSON after token array")
	}

	baseCfg := func() Config {
		c := DefaultConfig()
		c.Tokens = []TokenSpec{{
			Token:             "secret-token-value-for-testing-01",
			HostID:            "k3s-01",
			DefaultSourceType: "nginx_access",
		}}
		return c
	}

	c1 := baseCfg()
	c1.IngestRateLimitRPS = math.NaN()
	if err := c1.Validate(); err == nil {
		t.Fatal("expected error for NaN IngestRateLimitRPS")
	}

	c2 := baseCfg()
	c2.Tokens[0].RateLimitRPS = math.Inf(1)
	if err := c2.Validate(); err == nil {
		t.Fatal("expected error for +Inf per-token RateLimitRPS")
	}

	c3 := baseCfg()
	c3.LogLevel = "warnning"
	if err := c3.Validate(); err == nil {
		t.Fatal("expected error for invalid LogLevel")
	}
}
