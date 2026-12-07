package security

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/lly-1122/kubesight/services/kubesight-core/internal/config"
)

func TestTokenAuthenticator(t *testing.T) {
	secret2 := "second-secret-token-for-edge-host"
	sum2 := sha256.Sum256([]byte(secret2))

	auth, err := NewTokenAuthenticator([]config.TokenSpec{
		{
			ID:                "k3s-local",
			Token:             "first-secret-token-for-k3s-master",
			HostID:            "k3s-master-01",
			DefaultSourceType: "nginx_access",
		},
		{
			ID:                 "edge-vps",
			TokenSHA256:        hex.EncodeToString(sum2[:]),
			HostID:             "hk-edge-01",
			DefaultSourceType:  "nginx_access",
			AllowedSourceTypes: []string{"nginx_access", "nginx_error"},
		},
	})
	if err != nil {
		t.Fatalf("NewTokenAuthenticator: %v", err)
	}

	// 1. Bearer header works.
	req := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs", nil)
	req.Header.Set("Authorization", "bearer first-secret-token-for-k3s-master")
	p, err := auth.AuthenticateRequest(req)
	if err != nil || p.HostID != "k3s-master-01" {
		t.Fatalf("expected k3s-master-01 principal, got p=%+v err=%v", p, err)
	}

	// Locked source_type: empty -> default, same -> ok, other -> forbidden.
	if st, err := p.ResolveSourceType(""); err != nil || st != "nginx_access" {
		t.Fatalf("expected default nginx_access, got %q err=%v", st, err)
	}
	if _, err := p.ResolveSourceType("nginx_error"); !errors.Is(err, ErrSourceTypeForbidden) {
		t.Fatalf("expected ErrSourceTypeForbidden, got %v", err)
	}

	// 2. X-Ingest-Token works with SHA-256 stored token.
	req2 := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs", nil)
	req2.Header.Set("X-Ingest-Token", secret2)
	p2, err := auth.AuthenticateRequest(req2)
	if err != nil || p2.HostID != "hk-edge-01" {
		t.Fatalf("expected hk-edge-01 principal, got p=%+v err=%v", p2, err)
	}
	if st, err := p2.ResolveSourceType("nginx_error"); err != nil || st != "nginx_error" {
		t.Fatalf("expected allowed nginx_error, got %q err=%v", st, err)
	}

	// 3. Query string token MUST be rejected (never supported).
	req3 := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs?token=first-secret-token-for-k3s-master", nil)
	if _, err := auth.AuthenticateRequest(req3); !errors.Is(err, ErrMissingToken) {
		t.Fatalf("expected ErrMissingToken when token only in query string, got %v", err)
	}

	// 4. Invalid token returns ErrInvalidToken.
	req4 := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs", nil)
	req4.Header.Set("Authorization", "Bearer completely-wrong-secret-token")
	if _, err := auth.AuthenticateRequest(req4); !errors.Is(err, ErrInvalidToken) {
		t.Fatalf("expected ErrInvalidToken, got %v", err)
	}
}

func TestKeyedRateLimiterDeterministicAndBounded(t *testing.T) {
	now := time.Date(2026, 12, 7, 8, 0, 0, 0, time.UTC)
	limiter := NewKeyedRateLimiter(2, 2, 16, 1*time.Minute).WithClock(func() time.Time { return now })

	if d := limiter.Allow("token:a"); !d.Allowed || d.Remaining != 1 {
		t.Fatalf("first allow failed: %+v", d)
	}
	if d := limiter.Allow("token:a"); !d.Allowed || d.Remaining != 0 {
		t.Fatalf("second allow failed: %+v", d)
	}
	if d := limiter.Allow("token:a"); d.Allowed || d.RetryAfter <= 0 {
		t.Fatalf("expected third request to be rate limited: %+v", d)
	}

	// Advance clock by 500ms at 2 RPS -> 1 token refilled.
	now = now.Add(500 * time.Millisecond)
	if d := limiter.Allow("token:a"); !d.Allowed {
		t.Fatalf("expected refill after 500ms: %+v", d)
	}

	// Flood 50 distinct IPs; bucket table must remain bounded by maxKeys (16).
	for i := 0; i < 50; i++ {
		now = now.Add(time.Millisecond)
		limiter.Allow("ip:" + string(rune('a'+i%26)) + string(rune('0'+i/26)))
	}
	if limiter.Len() > 16 {
		t.Fatalf("rate limiter exceeded maxKeys=16: len=%d", limiter.Len())
	}
}

func TestExtractClientIP(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs", nil)
	req.RemoteAddr = "10.42.0.5:54321"
	req.Header.Set("X-Forwarded-For", "198.51.100.77, 10.42.0.1")

	if got := ExtractClientIP(req, true); got != "198.51.100.77" {
		t.Fatalf("trustProxy=true: got %q", got)
	}
	if got := ExtractClientIP(req, false); got != "10.42.0.5" {
		t.Fatalf("trustProxy=false: got %q", got)
	}

	// Leading invalid XFF hop falls through to next valid hop (including bracketed IPv6).
	req2 := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs", nil)
	req2.RemoteAddr = "10.42.0.5:54321"
	req2.Header.Set("X-Forwarded-For", "unknown, [2001:db8::5]:443, 10.42.0.1")
	if got := ExtractClientIP(req2, true); got != "2001:db8::5" {
		t.Fatalf("multi-hop XFF IPv6: got %q", got)
	}

	// Cloudflare Tunnel scenario: CF-Connecting-IP overrides X-Real-IP (cloudflared pod IP) and XFF when trustProxy=true.
	reqCF := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs", nil)
	reqCF.RemoteAddr = "10.42.0.5:54321"
	reqCF.Header.Set("CF-Connecting-IP", "203.0.113.42")
	reqCF.Header.Set("X-Real-IP", "10.42.0.99")
	reqCF.Header.Set("X-Forwarded-For", "198.51.100.77, 10.42.0.99")
	if got := ExtractClientIP(reqCF, true); got != "203.0.113.42" {
		t.Fatalf("CF-Connecting-IP precedence (trustProxy=true): got %q, want 203.0.113.42", got)
	}
	if got := ExtractClientIP(reqCF, false); got != "10.42.0.5" {
		t.Fatalf("CF-Connecting-IP ignored when trustProxy=false: got %q, want 10.42.0.5", got)
	}

	// IPv6 CF-Connecting-IP and invalid CF-Connecting-IP fallback to X-Real-IP -> XFF -> RemoteAddr.
	reqCFIPv6 := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs", nil)
	reqCFIPv6.RemoteAddr = "10.42.0.5:54321"
	reqCFIPv6.Header.Set("CF-Connecting-IP", " 2001:db8::42 ")
	reqCFIPv6.Header.Set("X-Real-IP", "10.42.0.99")
	if got := ExtractClientIP(reqCFIPv6, true); got != "2001:db8::42" {
		t.Fatalf("CF-Connecting-IP IPv6: got %q, want 2001:db8::42", got)
	}

	reqCFInvalid := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs", nil)
	reqCFInvalid.RemoteAddr = "10.42.0.5:54321"
	reqCFInvalid.Header.Set("CF-Connecting-IP", "not-an-ip")
	reqCFInvalid.Header.Set("X-Real-IP", "192.0.2.88")
	reqCFInvalid.Header.Set("X-Forwarded-For", "198.51.100.77")
	if got := ExtractClientIP(reqCFInvalid, true); got != "192.0.2.88" {
		t.Fatalf("invalid CF-Connecting-IP should fall back to X-Real-IP: got %q, want 192.0.2.88", got)
	}

	// Bracketed IPv6 without port in CF-Connecting-IP must parse cleanly (not fall back to X-Real-IP).
	reqCFBracket := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs", nil)
	reqCFBracket.RemoteAddr = "10.42.0.5:54321"
	reqCFBracket.Header.Set("CF-Connecting-IP", "[2001:db8::42]")
	reqCFBracket.Header.Set("X-Real-IP", "10.42.0.99")
	if got := ExtractClientIP(reqCFBracket, true); got != "2001:db8::42" {
		t.Fatalf("bracketed IPv6 CF-Connecting-IP: got %q, want 2001:db8::42", got)
	}

	// Multiple X-Forwarded-For header lines should be inspected sequentially (bounded by maxXFFHops).
	reqMultiXFF := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs", nil)
	reqMultiXFF.RemoteAddr = "10.42.0.5:54321"
	reqMultiXFF.Header.Add("X-Forwarded-For", "unknown")
	reqMultiXFF.Header.Add("X-Forwarded-For", "198.51.100.77, 10.42.0.1")
	if got := ExtractClientIP(reqMultiXFF, true); got != "198.51.100.77" {
		t.Fatalf("multi-header XFF: got %q, want 198.51.100.77", got)
	}

	if got := ExtractClientIP(nil, true); got != "unknown" {
		t.Fatalf("nil request should return unknown, got %q", got)
	}
}

func TestKeyedRateLimiterConcurrentRaceAndLRUEviction(t *testing.T) {
	limiter := NewKeyedRateLimiter(500, 50, 32, 20*time.Millisecond)

	var wg sync.WaitGroup
	for g := 0; g < 16; g++ {
		wg.Add(1)
		go func(worker int) {
			defer wg.Done()
			for i := 0; i < 200; i++ {
				key := fmt.Sprintf("ip:10.%d.%d.%d", worker, i/16, i%16)
				_ = limiter.AllowWithLimit(key, 100, 10)
				_ = limiter.Len()
			}
		}(g)
	}
	wg.Wait()

	if n := limiter.Len(); n > 32 {
		t.Fatalf("concurrent LRU exceeded maxKeys=32: len=%d", n)
	}
}
