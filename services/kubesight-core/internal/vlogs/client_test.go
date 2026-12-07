package vlogs

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/lly-1122/kubesight/services/kubesight-core/internal/schema"
)

func TestBuildFilterExprSafeAndInjectionProof(t *testing.T) {
	// Empty spec compiles to "*"
	got, err := BuildFilterExpr(QuerySpec{})
	if err != nil || got != "*" {
		t.Fatalf("empty spec: got %q err=%v", got, err)
	}

	minLat := 50.5
	maxLat := 1000.0
	spec := QuerySpec{
		HostIDs:             []string{"k3s-01", "edge-01"},
		Methods:             []string{"get", "POST"},
		StatusClasses:       []string{"4XX", "5xx"},
		PathPrefix:          "/api/",
		ExcludeStatic:       true,
		ExcludeInternalPoll: true,
		MinLatencyMS:        &minLat,
		MaxLatencyMS:        &maxLat,
		// Adversarial injection payload trying to break out of quotes or inject LogsQL pipe
		Search: `timeout | delete "all"`,
		Filters: []FieldFilter{
			{Field: "attrs.env", Op: "eq", Value: `prod" OR host_id:="other`},
			{Field: "path", Op: "contains", Value: "/v1/items.(test)?"},
		},
	}

	expr, err := BuildFilterExpr(spec)
	if err != nil {
		t.Fatalf("BuildFilterExpr failed: %v", err)
	}

	mustContain := []string{
		`(host_id:="k3s-01" OR host_id:="edge-01")`,
		`(method:="GET" OR method:="POST")`,
		`(status_class:="4xx" OR status_class:="5xx")`,
		`path:="/api/"*`,
		`-is_static:="true"`,
		`-is_internal_poll:="true"`,
		`latency_ms:>=50.5`,
		`latency_ms:<=1000`,
		`attrs.env:="prod\" OR host_id:=\"other"`,
		`"timeout" "|" "delete" "\"all\""`,
	}
	for _, sub := range mustContain {
		if !strings.Contains(expr, sub) {
			t.Errorf("compiled expr missing %q\nfull expr: %s", sub, expr)
		}
	}

	// Unsupported field must fail closed.
	_, err = BuildFilterExpr(QuerySpec{
		Filters: []FieldFilter{{Field: "_stream; drop", Op: "eq", Value: "x"}},
	})
	if err == nil {
		t.Fatal("expected error for unsupported filter field")
	}

	// Host filters must normalize case, trailing dot, port, and bracketed IPv6 to match ingest normalization.
	hostExpr, err := BuildFilterExpr(QuerySpec{
		Hosts: []string{"KubeSight.Example.COM:8080", "kubesight.example.com.", "[2001:db8::1]:443"},
	})
	if err != nil {
		t.Fatalf("BuildFilterExpr hosts normalization failed: %v", err)
	}
	wantHostExpr := `(host:="kubesight.example.com" OR host:="2001:db8::1")`
	if hostExpr != wantHostExpr {
		t.Fatalf("hosts normalization mismatch: got %q, want %q", hostExpr, wantHostExpr)
	}

	// Control-character-only values must NOT compile into empty LogsQL literals ("" / ""*).
	ctrlExpr, err := BuildFilterExpr(QuerySpec{
		PathExact:  "\x00\x01",
		PathPrefix: "\x00",
	})
	if err != nil || ctrlExpr != "*" {
		t.Fatalf("control-char-only PathExact/PathPrefix should compile to '*', got %q err=%v", ctrlExpr, err)
	}
	if _, err := BuildFilterExpr(QuerySpec{
		Filters: []FieldFilter{{Field: "path", Op: "eq", Value: "\x00\x1f"}},
	}); err == nil {
		t.Fatal("expected error for control-character-only FieldFilter value")
	}
}

func TestParseTimeWindowAndStepGuardrails(t *testing.T) {
	now := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)

	start, end, err := ParseTimeWindow("7d", "now", now, 30*24*time.Hour)
	if err != nil {
		t.Fatalf("ParseTimeWindow(7d): %v", err)
	}
	if end.Sub(start) != 7*24*time.Hour {
		t.Fatalf("expected 7d span, got %v", end.Sub(start))
	}

	// Exceeding maxRange fails.
	if _, _, err := ParseTimeWindow("45d", "now", now, 30*24*time.Hour); err == nil {
		t.Fatal("expected error when range exceeds 30d maxRange")
	}

	// Inverted range fails.
	if _, _, err := ParseTimeWindow("2026-12-07T13:00:00Z", "2026-12-07T12:00:00Z", now, 30*24*time.Hour); err == nil {
		t.Fatal("expected error when start >= end")
	}

	// Auto-step for 1h should be 1m.
	step, err := ResolveStep("", now.Add(-time.Hour), now)
	if err != nil || step != time.Minute {
		t.Fatalf("expected 1m auto-step for 1h, got %v err=%v", step, err)
	}

	// DoS step (5s over 30d = 518,400 buckets) must be rejected.
	if _, err := ResolveStep("5s", now.Add(-30*24*time.Hour), now); err == nil {
		t.Fatal("expected bucket limit rejection for 5s over 30d")
	}
}

func TestClientIngestAndReadProtocols(t *testing.T) {
	var capturedIngestQuery string
	var capturedIngestBody string

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/insert/jsonline":
			capturedIngestQuery = r.URL.RawQuery
			b, _ := io.ReadAll(r.Body)
			capturedIngestBody = string(b)
			w.WriteHeader(http.StatusNoContent)

		case "/select/logsql/query":
			_ = r.ParseForm()
			q := r.FormValue("query")
			if strings.HasSuffix(q, "| stats count() as total") {
				w.Header().Set("Content-Type", "application/stream+json")
				_, _ = io.WriteString(w, `{"total":"42"}`+"\n")
				return
			}
			if strings.Contains(q, "| stats by (path) count() as hits | sort by (hits desc, path asc) limit 10") {
				if !strings.Contains(q, `-path:=""`) {
					t.Errorf("expected non-empty path filter in facet stats query, got %q", q)
				}
				w.Header().Set("Content-Type", "application/stream+json")
				// Include a blank value and a 0-hit row to confirm defensive filtering.
				_, _ = io.WriteString(w, `{"path":"/api/agents","hits":"6"}`+"\n")
				_, _ = io.WriteString(w, `{"path":"   ","hits":"5"}`+"\n")
				_, _ = io.WriteString(w, `{"path":"/api/sessions","hits":"4"}`+"\n")
				_, _ = io.WriteString(w, `{"path":"/zero","hits":"0"}`+"\n")
				return
			}
			if strings.Contains(q, "| stats ") {
				w.Header().Set("Content-Type", "application/stream+json")
				_, _ = io.WriteString(w, `{"total":"10","ok_2xx":"7","redir_3xx":"1","err_4xx":"1","err_5xx":"1","avg_latency_ms":"24.556","p50_latency_ms":"15","p95_latency_ms":"NaN","p99_latency_ms":"88.1","unique_ips":"4","unique_paths":"3"}`+"\n")
				return
			}
			// Return 3 rows when limit=2 (since client asks limit+1=3) to prove HasMore=true.
			_, _ = io.WriteString(w, `{"_time":"2026-12-07T08:00:03Z","_msg":"GET /a 200","host_id":"h1","source_type":"nginx_access","path":"/a","status":"200","status_class":"2xx","latency_ms":"10.5","is_static":"false","is_internal_poll":"false"}`+"\n")
			_, _ = io.WriteString(w, `{"_time":"2026-12-07T08:00:02Z","_msg":"GET /b 500","host_id":"h1","source_type":"nginx_access","path":"/b","status":"500","status_class":"5xx","latency_ms":"45.2","is_static":"false","is_internal_poll":"false"}`+"\n")
			_, _ = io.WriteString(w, `{"_time":"2026-12-07T08:00:01Z","_msg":"GET /c 200","host_id":"h1","source_type":"nginx_access","path":"/c","status":"200","status_class":"2xx","latency_ms":"8.0","is_static":"false","is_internal_poll":"false"}`+"\n")

		case "/select/logsql/hits":
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"hits":[{"fields":{"status_class":"2xx"},"timestamps":["2026-12-07T08:00:00Z"],"values":[7],"total":7},{"fields":{"status_class":"5xx"},"timestamps":["2026-12-07T08:00:00Z"],"values":[1],"total":1}]}`)

		case "/health":
			w.WriteHeader(http.StatusOK)
			_, _ = io.WriteString(w, "OK")
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	client := NewClient(srv.URL, 5*time.Second, 5*time.Second)
	ctx := context.Background()

	// 1. Ingest
	err := client.Ingest(ctx, []schema.LogEvent{{
		Timestamp:  "2026-12-07T08:00:00Z",
		HostID:     "k3s-master-01",
		SourceType: "nginx_access",
		Method:     "GET",
		Path:       "/api/agents",
		Status:     200,
		Message:    "GET /api/agents 200 10.0ms",
	}})
	if err != nil {
		t.Fatalf("Ingest failed: %v", err)
	}
	if capturedIngestQuery != "_stream_fields=host_id,source_type&_time_field=timestamp&_msg_field=message" {
		t.Fatalf("unexpected ingest query params: %q", capturedIngestQuery)
	}
	var decoded map[string]any
	if err := json.Unmarshal([]byte(strings.TrimSpace(capturedIngestBody)), &decoded); err != nil {
		t.Fatalf("captured ingest NDJSON invalid: %v", err)
	}
	if decoded["host_id"] != "k3s-master-01" {
		t.Fatalf("unexpected ingested host_id: %+v", decoded)
	}

	spec := QuerySpec{
		Start: time.Date(2026, 12, 7, 7, 0, 0, 0, time.UTC),
		End:   time.Date(2026, 12, 7, 8, 0, 0, 0, time.UTC),
	}

	// 2. QueryLogs with limit=2 -> returns 2 items + HasMore=true
	qres, err := client.QueryLogs(ctx, spec, 2, 0, false)
	if err != nil {
		t.Fatalf("QueryLogs failed: %v", err)
	}
	if len(qres.Items) != 2 || !qres.HasMore {
		t.Fatalf("expected 2 items & HasMore=true, got len=%d hasMore=%v", len(qres.Items), qres.HasMore)
	}

	// 3. QueryHits
	hres, err := client.QueryHits(ctx, spec, time.Minute, "status_class", 8)
	if err != nil || hres.Total != 8 || len(hres.Series) != 2 {
		t.Fatalf("unexpected QueryHits result: %+v err=%v", hres, err)
	}

	// 4. QueryFieldValues (exact LogsQL stats by + blank filtering + allowlist guard)
	fvals, err := client.QueryFieldValues(ctx, spec, "path", 10)
	if err != nil || len(fvals) != 2 || fvals[0].Value != "/api/agents" || fvals[0].Hits != 6 || fvals[1].Value != "/api/sessions" || fvals[1].Hits != 4 {
		t.Fatalf("unexpected QueryFieldValues: %+v err=%v", fvals, err)
	}
	if _, err := client.QueryFieldValues(ctx, spec, "user_agent; drop", 10); err == nil {
		t.Fatal("expected QueryFieldValues to reject unallowlisted facet field")
	}

	// 5. QuerySummary (verifying NaN becomes 0 safely and ErrorRatePct = 20%)
	sres, err := client.QuerySummary(ctx, spec)
	if err != nil {
		t.Fatalf("QuerySummary failed: %v", err)
	}
	if sres.Total != 10 || sres.ErrorRatePct != 20 || sres.P95LatencyMS != 0 || sres.AvgLatencyMS != 24.56 {
		t.Fatalf("unexpected SummaryResult: %+v", sres)
	}

	// 5b. QueryCount (lightweight denominator query for /facets)
	cnt, err := client.QueryCount(ctx, spec)
	if err != nil || cnt != 42 {
		t.Fatalf("unexpected QueryCount: cnt=%d err=%v", cnt, err)
	}

	// 6. HealthCheck
	if err := client.HealthCheck(ctx); err != nil {
		t.Fatalf("HealthCheck failed: %v", err)
	}
}
