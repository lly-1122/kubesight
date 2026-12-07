package server

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/lly-1122/kubesight/services/kubesight-core/internal/config"
	"github.com/lly-1122/kubesight/services/kubesight-core/internal/ingest"
	"github.com/lly-1122/kubesight/services/kubesight-core/internal/query"
	"github.com/lly-1122/kubesight/services/kubesight-core/internal/schema"
	"github.com/lly-1122/kubesight/services/kubesight-core/internal/security"
	"github.com/lly-1122/kubesight/services/kubesight-core/internal/vlogs"
)

// TestEndToEndIngestToQueryPipeline exercises the full HTTP stack:
// Vector gzip payload -> /ingest/v1/logs -> mock VictoriaLogs -> /api/v1/logs/{query,hits,facets,summary,schema}.
func TestEndToEndIngestToQueryPipeline(t *testing.T) {
	var (
		mu       sync.Mutex
		stored   []map[string]any
		lastForm string
	)

	mockVL := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/health":
			w.WriteHeader(http.StatusOK)
			_, _ = io.WriteString(w, "OK")

		case "/insert/jsonline":
			scanner := bufio.NewScanner(r.Body)
			mu.Lock()
			for scanner.Scan() {
				line := bytes.TrimSpace(scanner.Bytes())
				if len(line) == 0 {
					continue
				}
				var m map[string]any
				if err := json.Unmarshal(line, &m); err != nil {
					mu.Unlock()
					http.Error(w, err.Error(), http.StatusBadRequest)
					return
				}
				stored = append(stored, m)
			}
			mu.Unlock()
			w.WriteHeader(http.StatusNoContent)

		case "/select/logsql/query":
			_ = r.ParseForm()
			q := r.FormValue("query")
			mu.Lock()
			lastForm = q
			rows := append([]map[string]any(nil), stored...)
			mu.Unlock()

			if strings.Contains(q, "| stats by (") {
				_, _ = io.WriteString(w, `{"path":"/api/sessions","hits":"1"}`+"\n")
				return
			}
			if strings.Contains(q, "| stats ") {
				_, _ = io.WriteString(w, `{"total":"2","ok_2xx":"1","redir_3xx":"0","err_4xx":"0","err_5xx":"1","avg_latency_ms":"62.5","p50_latency_ms":"15","p95_latency_ms":"110","p99_latency_ms":"110","unique_ips":"1","unique_paths":"2"}`+"\n")
				return
			}
			enc := json.NewEncoder(w)
			for _, row := range rows {
				if strings.Contains(q, `-is_internal_poll:="true"`) && row["is_internal_poll"] == true {
					continue
				}
				flat := map[string]string{
					"_time":            toStr(row["timestamp"]),
					"_msg":             toStr(row["message"]),
					"host_id":          toStr(row["host_id"]),
					"source_type":      toStr(row["source_type"]),
					"host":             toStr(row["host"]),
					"method":           toStr(row["method"]),
					"path":             toStr(row["path"]),
					"status":           toStr(row["status"]),
					"status_class":     toStr(row["status_class"]),
					"latency_ms":       toStr(row["latency_ms"]),
					"client_ip":        toStr(row["client_ip"]),
					"is_static":        toStr(row["is_static"]),
					"is_internal_poll": toStr(row["is_internal_poll"]),
				}
				_ = enc.Encode(flat)
			}

		case "/select/logsql/hits":
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"hits":[{"fields":{"status_class":"5xx"},"timestamps":["2026-12-07T08:00:00Z"],"values":[1],"total":1}]}`)

		default:
			http.NotFound(w, r)
		}
	}))
	defer mockVL.Close()

	auth, err := security.NewTokenAuthenticator([]config.TokenSpec{{
		ID:                "k3s-main",
		Token:             "integration-secret-token-abcdef123456",
		HostID:            "k3s-master-01",
		DefaultSourceType: "nginx_access",
	}})
	if err != nil {
		t.Fatalf("NewTokenAuthenticator: %v", err)
	}

	nc := schema.NewNoiseClassifier(schema.NoiseConfig{})
	vlClient := vlogs.NewClient(mockVL.URL, 5*time.Second, 5*time.Second)

	h := NewHandler(Dependencies{
		IngestHandler: ingest.NewHandler(
			auth,
			security.NewKeyedRateLimiter(100, 100, 64, time.Minute),
			security.NewKeyedRateLimiter(100, 100, 64, time.Minute),
			nc,
			vlClient,
			nil,
			ingest.Options{MaxBodyBytes: 1 << 20, MaxBatchEvents: 100, TrustProxyHeaders: true},
		),
		QueryHandler:  query.NewHandler(vlClient, nc, nil, query.Options{MaxLimit: 100, MaxRange: 30 * 24 * time.Hour, QueryTimeout: 5 * time.Second}),
		HealthChecker: vlClient,
		Version:       "test-v1",
	})

	// 1. Healthz & Readyz (GET + HEAD)
	for _, path := range []string{"/healthz", "/readyz"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("%s expected 200, got %d body=%s", path, rec.Code, rec.Body.String())
		}
		if rec.Header().Get("X-Request-Id") == "" || rec.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Fatalf("missing security headers on %s: %v", path, rec.Header())
		}
		recHead := httptest.NewRecorder()
		h.ServeHTTP(recHead, httptest.NewRequest(http.MethodHead, path, nil))
		if recHead.Code != http.StatusOK || recHead.Body.Len() != 0 {
			t.Fatalf("HEAD %s expected 200 with empty body, got %d body=%q", path, recHead.Code, recHead.Body.String())
		}
	}

	// 2. Gzip ingest batch (1 poll log + 1 real 502 log with spoofed host_id)
	var gzBuf bytes.Buffer
	gz := gzip.NewWriter(&gzBuf)
	_, _ = gz.Write([]byte(`[
		{"host_id":"fake","method":"GET","path":"/prom/api/v1/query","status":200,"request_time":0.015,"client_ip":"198.51.100.5"},
		{"host_id":"fake","method":"POST","path":"/api/sessions","status":502,"request_time":0.110,"client_ip":"198.51.100.5"}
	]`))
	_ = gz.Close()

	ingReq := httptest.NewRequest(http.MethodPost, "/ingest/v1/logs", &gzBuf)
	ingReq.Header.Set("Authorization", "Bearer integration-secret-token-abcdef123456")
	ingReq.Header.Set("Content-Encoding", "gzip")
	ingRec := httptest.NewRecorder()
	h.ServeHTTP(ingRec, ingReq)
	if ingRec.Code != http.StatusAccepted {
		t.Fatalf("ingest expected 202, got %d body=%s", ingRec.Code, ingRec.Body.String())
	}

	// 3. Query excluding internal poll -> returns only the 502 /api/sessions log with authoritative host_id
	qReq := httptest.NewRequest(http.MethodPost, "/api/v1/logs/query", strings.NewReader(`{"start":"1h","exclude_internal_poll":true}`))
	qRec := httptest.NewRecorder()
	h.ServeHTTP(qRec, qReq)
	if qRec.Code != http.StatusOK {
		t.Fatalf("query expected 200, got %d body=%s", qRec.Code, qRec.Body.String())
	}
	var qResp struct {
		Count int               `json:"count"`
		Items []schema.LogEvent `json:"items"`
	}
	if err := json.Unmarshal(qRec.Body.Bytes(), &qResp); err != nil {
		t.Fatalf("decode query response: %v", err)
	}
	if qResp.Count != 1 || qResp.Items[0].Path != "/api/sessions" || qResp.Items[0].HostID != "k3s-master-01" {
		t.Fatalf("unexpected query result: %+v (lastForm=%s)", qResp, lastForm)
	}

	// 4. Hits, Facets, Summary, Schema, and 404 JSON
	for _, ep := range []string{"/api/v1/logs/hits", "/api/v1/logs/facets", "/api/v1/logs/summary", "/api/v1/logs/schema"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, ep, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("%s expected 200, got %d body=%s", ep, rec.Code, rec.Body.String())
		}
	}

	rec404 := httptest.NewRecorder()
	h.ServeHTTP(rec404, httptest.NewRequest(http.MethodGet, "/unknown/path", nil))
	if rec404.Code != http.StatusNotFound || !strings.Contains(rec404.Body.String(), `"not_found"`) {
		t.Fatalf("expected structured 404, got %d %s", rec404.Code, rec404.Body.String())
	}
}

func toStr(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return ""
	}
	return strings.Trim(string(b), `"`)
}
