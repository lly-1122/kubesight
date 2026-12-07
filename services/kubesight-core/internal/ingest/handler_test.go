package ingest

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/lly-1122/kubesight/services/kubesight-core/internal/config"
	"github.com/lly-1122/kubesight/services/kubesight-core/internal/schema"
	"github.com/lly-1122/kubesight/services/kubesight-core/internal/security"
)

type spyWriter struct {
	batches [][]schema.LogEvent
	err     error
}

func (s *spyWriter) Ingest(_ context.Context, events []schema.LogEvent) error {
	if s.err != nil {
		return s.err
	}
	cp := make([]schema.LogEvent, len(events))
	copy(cp, events)
	s.batches = append(s.batches, cp)
	return nil
}

func newTestHandler(t *testing.T, writer LogWriter, opts Options, tokenRPS float64, tokenBurst int) *Handler {
	t.Helper()
	auth, err := security.NewTokenAuthenticator([]config.TokenSpec{
		{
			ID:                 "tok-k3s",
			Token:              "valid-ingest-token-1234567890",
			HostID:             "k3s-master-01",
			DefaultSourceType:  "nginx_access",
			AllowedSourceTypes: []string{"nginx_access", "nginx_error"},
		},
	})
	if err != nil {
		t.Fatalf("NewTokenAuthenticator: %v", err)
	}
	tokLim := security.NewKeyedRateLimiter(tokenRPS, tokenBurst, 64, time.Minute)
	ipLim := security.NewKeyedRateLimiter(1000, 1000, 64, time.Minute)
	return NewHandler(auth, tokLim, ipLim, schema.NewNoiseClassifier(schema.NoiseConfig{}), writer, nil, opts).
		WithClock(func() time.Time { return time.Date(2026, 12, 7, 8, 0, 0, 0, time.UTC) })
}

func TestIngestFormatsAndHostIDSpoofingProtection(t *testing.T) {
	writer := &spyWriter{}
	h := newTestHandler(t, writer, Options{MaxBodyBytes: 1 << 20, MaxBatchEvents: 100}, 100, 100)

	// 1. JSON Array (Vector default) with spoofed host_id and missing source_type.
	bodyArr := `[{"host_id":"evil-spoof","method":"GET","path":"/api/agents","status":200,"request_time":0.025},{"method":"GET","path":"/prom/api/v1/query","status":200}]`
	req := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs", strings.NewReader(bodyArr))
	req.Header.Set("Authorization", "Bearer valid-ingest-token-1234567890")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusAccepted {
		t.Fatalf("expected 202, got %d body=%s", rec.Code, rec.Body.String())
	}
	if len(writer.batches) != 1 || len(writer.batches[0]) != 2 {
		t.Fatalf("expected 1 batch with 2 events, got %+v", writer.batches)
	}
	ev0 := writer.batches[0][0]
	ev1 := writer.batches[0][1]
	if ev0.HostID != "k3s-master-01" || ev0.SourceType != "nginx_access" {
		t.Fatalf("host_id/source_type not enforced: %+v", ev0)
	}
	if ev0.LatencyMS != 25 || ev0.IsInternalPoll {
		t.Fatalf("unexpected ev0 normalization: %+v", ev0)
	}
	if !ev1.IsInternalPoll {
		t.Fatalf("expected /prom/api/v1/query GET to be marked is_internal_poll=true")
	}

	// 2. Gzip-compressed NDJSON
	var gzBuf bytes.Buffer
	gzw := gzip.NewWriter(&gzBuf)
	_, _ = gzw.Write([]byte("{\"method\":\"POST\",\"path\":\"/api/sessions\",\"status\":201,\"source_type\":\"nginx_error\"}\n{\"method\":\"GET\",\"path\":\"/assets/app.js\",\"status\":200}\n"))
	_ = gzw.Close()

	req2 := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs", &gzBuf)
	req2.Header.Set("X-Ingest-Token", "valid-ingest-token-1234567890")
	req2.Header.Set("Content-Encoding", "gzip")
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req2)

	if rec2.Code != http.StatusAccepted {
		t.Fatalf("gzip NDJSON expected 202, got %d body=%s", rec2.Code, rec2.Body.String())
	}
	if len(writer.batches) != 2 || writer.batches[1][0].SourceType != "nginx_error" || !writer.batches[1][1].IsStatic {
		t.Fatalf("unexpected gzip NDJSON output: %+v", writer.batches[1])
	}
}

func TestIngestSecurityGuardrails(t *testing.T) {
	writer := &spyWriter{}
	h := newTestHandler(t, writer, Options{MaxBodyBytes: 2048, MaxBatchEvents: 3}, 1, 2)

	// 1. Missing token -> 401
	req := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs", strings.NewReader(`{"path":"/"}`))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("missing token: expected 401, got %d", rec.Code)
	}

	// 2. Unauthorized source_type -> 403 and zero writes
	req2 := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs", strings.NewReader(`{"source_type":"k8s_audit","path":"/"}`))
	req2.Header.Set("Authorization", "Bearer valid-ingest-token-1234567890")
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusForbidden {
		t.Fatalf("forbidden source_type: expected 403, got %d", rec2.Code)
	}
	if len(writer.batches) != 0 {
		t.Fatal("expected zero writes when source_type is forbidden")
	}

	// 3. Zip-bomb defense: small compressed payload expanding > 2048 bytes -> 413
	var bomb bytes.Buffer
	gzw := gzip.NewWriter(&bomb)
	_, _ = gzw.Write([]byte(`{"message":"` + strings.Repeat("A", 8192) + `"}`))
	_ = gzw.Close()
	if bomb.Len() >= 2048 {
		t.Fatalf("test assumption failed: compressed bomb should be < 2048 bytes, got %d", bomb.Len())
	}
	req3 := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs", &bomb)
	req3.Header.Set("Authorization", "Bearer valid-ingest-token-1234567890")
	req3.Header.Set("Content-Encoding", "gzip")
	rec3 := httptest.NewRecorder()
	h.ServeHTTP(rec3, req3)
	if rec3.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("zip-bomb: expected 413, got %d body=%s", rec3.Code, rec3.Body.String())
	}

	// 4. Token rate limit exhausted (burst was 2, consumed by req2 + req3) -> 429 + Retry-After
	req4 := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs", strings.NewReader(`{"path":"/ok"}`))
	req4.Header.Set("Authorization", "Bearer valid-ingest-token-1234567890")
	rec4 := httptest.NewRecorder()
	h.ServeHTTP(rec4, req4)
	if rec4.Code != http.StatusTooManyRequests || rec4.Header().Get("Retry-After") == "" {
		t.Fatalf("expected 429 with Retry-After, got %d headers=%v", rec4.Code, rec4.Header())
	}
}

func TestIngestBatchCapAndUpstreamErrors(t *testing.T) {
	writer := &spyWriter{}
	h := newTestHandler(t, writer, Options{MaxBodyBytes: 1 << 20, MaxBatchEvents: 2}, 100, 100)

	// 3 events exceeds MaxBatchEvents=2 -> 413
	req := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs", strings.NewReader(`[{"path":"/1"},{"path":"/2"},{"path":"/3"}]`))
	req.Header.Set("Authorization", "Bearer valid-ingest-token-1234567890")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("batch cap: expected 413, got %d", rec.Code)
	}

	// Upstream error -> 502
	writer.err = errors.New("connection refused")
	req2 := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs", strings.NewReader(`{"path":"/ok"}`))
	req2.Header.Set("Authorization", "Bearer valid-ingest-token-1234567890")
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusBadGateway {
		t.Fatalf("upstream error: expected 502, got %d", rec2.Code)
	}
	var errResp map[string]map[string]string
	_ = json.Unmarshal(rec2.Body.Bytes(), &errResp)
	if errResp["error"]["code"] != "upstream_error" {
		t.Fatalf("unexpected error payload: %+v", errResp)
	}

	// Non-string source_type must fail with 400 invalid_source_type.
	writer.err = nil
	req3 := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs", strings.NewReader(`{"source_type":123,"path":"/ok"}`))
	req3.Header.Set("Authorization", "Bearer valid-ingest-token-1234567890")
	rec3 := httptest.NewRecorder()
	h.ServeHTTP(rec3, req3)
	if rec3.Code != http.StatusBadRequest || !strings.Contains(rec3.Body.String(), `"invalid_source_type"`) {
		t.Fatalf("non-string source_type: expected 400 invalid_source_type, got %d body=%s", rec3.Code, rec3.Body.String())
	}
}

func TestIngestCloudflareTunnelIPRateLimitIsolation(t *testing.T) {
	writer := &spyWriter{}
	auth, err := security.NewTokenAuthenticator([]config.TokenSpec{
		{
			ID:                "tok-edge",
			Token:             "valid-ingest-token-1234567890",
			HostID:            "edge-01",
			DefaultSourceType: "nginx_access",
		},
	})
	if err != nil {
		t.Fatalf("NewTokenAuthenticator: %v", err)
	}
	now := time.Date(2026, 12, 7, 8, 0, 0, 0, time.UTC)
	tokLim := security.NewKeyedRateLimiter(100, 100, 64, time.Minute).WithClock(func() time.Time { return now })
	// Strict per-IP burst=1 so any IP bucket collision immediately returns 429.
	ipLim := security.NewKeyedRateLimiter(1, 1, 64, time.Minute).WithClock(func() time.Time { return now })
	h := NewHandler(auth, tokLim, ipLim, schema.NewNoiseClassifier(schema.NoiseConfig{}), writer, nil, Options{
		MaxBodyBytes:      1 << 20,
		MaxBatchEvents:    100,
		TrustProxyHeaders: true,
	}).WithClock(func() time.Time { return now })

	sendViaTunnel := func(cfIP string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs", strings.NewReader(`{"path":"/ok"}`))
		req.RemoteAddr = "10.42.0.5:54321"
		req.Header.Set("Authorization", "Bearer valid-ingest-token-1234567890")
		req.Header.Set("X-Real-IP", "10.42.0.99") // shared cloudflared pod IP
		req.Header.Set("CF-Connecting-IP", cfIP)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}

	if rec := sendViaTunnel("203.0.113.10"); rec.Code != http.StatusAccepted {
		t.Fatalf("agent 1 first push expected 202, got %d body=%s", rec.Code, rec.Body.String())
	}
	// Distinct CF-Connecting-IP behind same cloudflared pod IP must NOT collide on IP bucket.
	if rec := sendViaTunnel("203.0.113.11"); rec.Code != http.StatusAccepted {
		t.Fatalf("agent 2 first push expected 202 (isolated IP bucket), got %d body=%s", rec.Code, rec.Body.String())
	}
	// Same CF-Connecting-IP hitting burst=1 again MUST be rate-limited.
	if rec := sendViaTunnel("203.0.113.10"); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("agent 1 second push expected 429, got %d body=%s", rec.Code, rec.Body.String())
	}
}
