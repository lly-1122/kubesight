package schema

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestNormalizeNginxEventAndSecurityOverwrite(t *testing.T) {
	nc := NewNoiseClassifier(NoiseConfig{})
	now := time.Date(2026, 12, 7, 8, 0, 0, 0, time.UTC)

	raw := map[string]any{
		"timestamp":              "2026-12-07T12:50:20+08:00",
		"host_id":                "spoofed-host-999",
		"source_type":            "spoofed_source",
		"host":                   "kubesight.example.com",
		"method":                 "get",
		"request_uri":            "/api/v1/alerts?state=firing&limit=50",
		"status":                 json.Number("502"),
		"request_time":           "0.145",
		"upstream_response_time": "0.012, 0.130",
		"http_x_forwarded_for":   "198.51.100.24, 10.42.0.1",
		"body_bytes_sent":        json.Number("2048"),
		"attrs": map[string]any{
			"cluster":  "main",
			"_time":    "evil-override",
			"host_id":  "evil-host",
			"bad key!": "ignored",
		},
	}

	ev := NormalizeRawEvent(raw, "k3s-master-01", "nginx_access", now, nc)

	if ev.HostID != "k3s-master-01" {
		t.Fatalf("host_id was not forcibly overwritten: got %q", ev.HostID)
	}
	if ev.SourceType != "nginx_access" {
		t.Fatalf("source_type mismatch: got %q", ev.SourceType)
	}
	if ev.Timestamp != "2026-12-07T04:50:20Z" {
		t.Fatalf("unexpected UTC timestamp: %q", ev.Timestamp)
	}
	if ev.Method != "GET" {
		t.Fatalf("expected uppercase GET, got %q", ev.Method)
	}
	if ev.Path != "/api/v1/alerts" || ev.QueryString != "state=firing&limit=50" {
		t.Fatalf("unexpected path/query split: path=%q qs=%q", ev.Path, ev.QueryString)
	}
	if ev.Status != 502 || ev.StatusClass != "5xx" || ev.Level != "error" {
		t.Fatalf("unexpected status/class/level: %d / %s / %s", ev.Status, ev.StatusClass, ev.Level)
	}
	if ev.LatencyMS != 145 {
		t.Fatalf("expected latency_ms=145, got %v", ev.LatencyMS)
	}
	if ev.UpstreamLatencyMS != 142 {
		t.Fatalf("expected upstream_latency_ms=142, got %v", ev.UpstreamLatencyMS)
	}
	if ev.ClientIP != "198.51.100.24" {
		t.Fatalf("expected client_ip=198.51.100.24, got %q", ev.ClientIP)
	}
	if ev.BytesSent != 2048 {
		t.Fatalf("expected bytes_sent=2048, got %d", ev.BytesSent)
	}
	if ev.Message != "GET /api/v1/alerts 502 145.0ms" {
		t.Fatalf("unexpected synthesized message: %q", ev.Message)
	}
	if ev.IsStatic || ev.IsInternalPoll {
		t.Fatalf("business alert API should not be classified as noise: static=%v poll=%v", ev.IsStatic, ev.IsInternalPoll)
	}
	if len(ev.Attrs) != 1 || ev.Attrs["cluster"] != "main" {
		t.Fatalf("reserved/invalid attrs were not filtered cleanly: %+v", ev.Attrs)
	}
}

func TestNoiseClassifierSafetyAndAccuracy(t *testing.T) {
	nc := NewNoiseClassifier(NoiseConfig{
		ExtraStaticPrefixes: []string{"/cdn/"},
		ExtraPollPaths:      []string{"/custom/heartbeat"},
	})

	cases := []struct {
		method     string
		path       string
		wantStatic bool
		wantPoll   bool
	}{
		{"GET", "/assets/index-abc123.js", true, false},
		{"GET", "/favicon.ico", true, false},
		{"HEAD", "/fonts/NotoSansSC.woff2", true, false},
		{"GET", "/cdn/logo.png", true, false},
		{"GET", "/prom/api/v1/query", false, true},
		{"GET", "/prom/api/v1/query_range", false, true},
		{"GET", "/headlamp/clusters/main/api/v1/pods", false, true},
		{"GET", "/dispatcher/alerts", false, true},
		{"GET", "/dispatcher/am/alerts", false, true},
		{"GET", "/dispatcher/am/silences", false, true},
		{"POST", "/dispatcher/am/alerts", false, false},
		{"POST", "/dispatcher/am/silences", false, false},
		{"GET", "/guard/status", false, true},
		{"GET", "/_auth_verify", false, true},
		{"GET", "/api/v1/logs/facets", false, true},
		{"GET", "/custom/heartbeat/", false, true},
		// Read-only Log Insights POST endpoints ARE classified as internal poll so UI doesn't self-pollute.
		{"POST", "/core/v1/logs/query", false, true},
		{"POST", "/core/v1/logs/hits", false, true},
		{"POST", "/core/v1/logs/facets", false, true},
		{"POST", "/core/v1/logs/summary", false, true},
		{"POST", "/api/v1/logs/query", false, true},
		// Critical security invariant: mutating HTTP methods & non-allowlisted POSTs are NEVER hidden!
		{"POST", "/core/v1/logs/unknown", false, false},
		{"DELETE", "/core/v1/logs/query", false, false},
		{"POST", "/prom/api/v1/query", false, false},
		{"DELETE", "/headlamp/clusters/main/api/v1/pods/demo", false, false},
		{"POST", "/assets/upload.js", false, false},
		{"POST", "/auth/login", false, false},
		{"GET", "/api/sessions/123", false, false},
		// Critical security invariant: path traversal probes MUST NEVER be hidden as noise!
		{"GET", "/assets/../../etc/passwd", false, false},
		{"GET", "/static/%2e%2e/secrets.js", false, false},
		{"GET", "/headlamp/clusters/../../../secrets", false, false},
		{"GET", `/assets/..\windows.css`, false, false},
	}

	for _, tc := range cases {
		gotStatic, gotPoll := nc.Classify(tc.method, tc.path)
		if gotStatic != tc.wantStatic || gotPoll != tc.wantPoll {
			t.Errorf("Classify(%s, %s) = (static=%v, poll=%v), want (static=%v, poll=%v)",
				tc.method, tc.path, gotStatic, gotPoll, tc.wantStatic, tc.wantPoll)
		}
	}
}

func TestFromVictoriaLogsRowRoundTrip(t *testing.T) {
	row := map[string]string{
		"_time":            "2026-12-07T04:50:20.123Z",
		"_msg":             "GET /api/agents 200 12.3ms",
		"host_id":          "k3s-master-01",
		"source_type":      "nginx_access",
		"host":             "kubesight.example.com",
		"method":           "GET",
		"path":             "/api/agents",
		"status":           "200",
		"status_class":     "2xx",
		"latency_ms":       "12.3456",
		"client_ip":        "203.0.113.10",
		"bytes_sent":       "4096",
		"is_static":        "false",
		"is_internal_poll": "false",
		"attrs.env":        "prod",
	}

	ev := FromVictoriaLogsRow(row)
	if ev.Timestamp != "2026-12-07T04:50:20.123Z" || ev.Message != "GET /api/agents 200 12.3ms" {
		t.Fatalf("unexpected time/msg: %+v", ev)
	}
	if ev.Status != 200 || ev.LatencyMS != 12.346 || ev.BytesSent != 4096 {
		t.Fatalf("unexpected numeric fields: status=%d lat=%v bytes=%d", ev.Status, ev.LatencyMS, ev.BytesSent)
	}
	if ev.IsStatic || ev.IsInternalPoll {
		t.Fatalf("expected bool false fields")
	}
	if ev.Attrs["env"] != "prod" {
		t.Fatalf("expected attrs.env=prod, got %+v", ev.Attrs)
	}
}

func TestNormalizeEdgeCasesHostPortZeroLatencyAndMalformedNginx(t *testing.T) {
	nc := NewNoiseClassifier(NoiseConfig{})
	now := time.Date(2026, 12, 7, 8, 0, 0, 0, time.UTC)

	// 1. Zero latency must be marshaled as "latency_ms":0 (NOT omitted via omitempty)
	//    and host port + IPv6 + "-" placeholders + nested attrs + oversized XFF must normalize cleanly.
	longXFF := "unknown, -, [2001:db8::9]:54321" + strings.Repeat(", 10.0.0.1", 30)
	raw := map[string]any{
		"host":          "KubeSight.Example.COM:8080",
		"method":        "GET",
		"path":          "/api/fast",
		"status":        "-",
		"status_code":   json.Number("200"),
		"request_time":  "0.000",
		"x_forwarded_for": longXFF,
		"attrs": map[string]any{
			"ok":     "val",
			"nested": map[string]any{"deep": map[string]any{"a": 1}},
		},
	}
	ev := NormalizeRawEvent(raw, "k3s-01", "nginx_access", now, nc)
	if ev.Host != "kubesight.example.com" {
		t.Fatalf("expected lowercase port-stripped host, got %q", ev.Host)
	}
	if ev.Status != 200 || ev.StatusClass != "2xx" {
		t.Fatalf("expected fallback status_code=200 when status='-', got %d (%s)", ev.Status, ev.StatusClass)
	}
	if ev.ClientIP != "2001:db8::9" {
		t.Fatalf("expected IPv6 client_ip=2001:db8::9, got %q", ev.ClientIP)
	}
	if len(ev.Attrs) != 1 || ev.Attrs["ok"] != "val" {
		t.Fatalf("nested attr object should be safely skipped, got %+v", ev.Attrs)
	}
	encoded, err := json.Marshal(ev)
	if err != nil {
		t.Fatalf("marshal LogEvent: %v", err)
	}
	if !strings.Contains(string(encoded), `"latency_ms":0`) {
		t.Fatalf("zero latency_ms must NOT be omitted from JSON: %s", string(encoded))
	}

	// 2. Bracketed IPv6 host with port and bare IPv6 host
	evIPv6 := NormalizeRawEvent(map[string]any{"host": "[2001:db8::1]:443", "request_time": "-"}, "k3s-01", "nginx_access", now, nc)
	if evIPv6.Host != "2001:db8::1" || evIPv6.LatencyMS != 0 {
		t.Fatalf("unexpected IPv6 host/dash request_time: host=%q lat=%v", evIPv6.Host, evIPv6.LatencyMS)
	}
	evBareIPv6 := NormalizeRawEvent(map[string]any{"host": "2001:db8::2"}, "k3s-01", "nginx_access", now, nc)
	if evBareIPv6.Host != "2001:db8::2" {
		t.Fatalf("bare IPv6 host was mangled: %q", evBareIPv6.Host)
	}
}

func TestNormalizeClientIPCloudflarePrecedence(t *testing.T) {
	nc := NewNoiseClassifier(NoiseConfig{})
	now := time.Date(2026, 12, 7, 8, 0, 0, 0, time.UTC)

	// 1. cf_connecting_ip takes highest precedence over client_ip / x_forwarded_for / remote_addr.
	ev1 := NormalizeRawEvent(map[string]any{
		"cf_connecting_ip":     "203.0.113.55",
		"http_cf_connecting_ip": "198.51.100.1",
		"client_ip":            "10.42.0.99",
		"x_forwarded_for":      "192.0.2.10, 10.42.0.99",
		"remote_addr":          "10.42.0.99",
	}, "k3s-01", "nginx_access", now, nc)
	if ev1.ClientIP != "203.0.113.55" {
		t.Fatalf("expected cf_connecting_ip=203.0.113.55, got %q", ev1.ClientIP)
	}

	// 2. http_cf_connecting_ip works when cf_connecting_ip is absent or placeholder "-".
	ev2 := NormalizeRawEvent(map[string]any{
		"cf_connecting_ip":      "-",
		"http_cf_connecting_ip": "2001:db8::77",
		"client_ip":             "10.42.0.99",
		"remote_addr":           "10.42.0.99",
	}, "k3s-01", "nginx_access", now, nc)
	if ev2.ClientIP != "2001:db8::77" {
		t.Fatalf("expected http_cf_connecting_ip=2001:db8::77, got %q", ev2.ClientIP)
	}

	// 3. Malformed cf_connecting_ip falls through cleanly to http_cf_connecting_ip, then client_ip.
	ev3 := NormalizeRawEvent(map[string]any{
		"cf_connecting_ip": "invalid-ip",
		"client_ip":        "198.51.100.20",
		"remote_addr":      "10.42.0.99",
	}, "k3s-01", "nginx_access", now, nc)
	if ev3.ClientIP != "198.51.100.20" {
		t.Fatalf("expected fallback to client_ip=198.51.100.20, got %q", ev3.ClientIP)
	}

	// 4. Empty cf_connecting_ip (non-CF LAN traffic) falls back to client_ip / x_forwarded_for / x_real_ip / remote_addr.
	ev4 := NormalizeRawEvent(map[string]any{
		"cf_connecting_ip": "",
		"remote_addr":      "192.168.10.25",
	}, "k3s-01", "nginx_access", now, nc)
	if ev4.ClientIP != "192.168.10.25" {
		t.Fatalf("expected fallback to remote_addr=192.168.10.25, got %q", ev4.ClientIP)
	}

	// 5. Bracketed IPv6 without port in cf_connecting_ip parses cleanly.
	ev5 := NormalizeRawEvent(map[string]any{
		"cf_connecting_ip": "[2001:db8::99]",
		"client_ip":        "10.42.0.99",
	}, "k3s-01", "nginx_access", now, nc)
	if ev5.ClientIP != "2001:db8::99" {
		t.Fatalf("expected bracketed IPv6 cf_connecting_ip=2001:db8::99, got %q", ev5.ClientIP)
	}

	// 6. x_real_ip fallback works when cf_connecting_ip / client_ip / x_forwarded_for are absent.
	ev6 := NormalizeRawEvent(map[string]any{
		"x_real_ip":   "198.51.100.33",
		"remote_addr": "10.42.0.1",
	}, "k3s-01", "nginx_access", now, nc)
	if ev6.ClientIP != "198.51.100.33" {
		t.Fatalf("expected x_real_ip fallback=198.51.100.33, got %q", ev6.ClientIP)
	}

	// 7. GET /dispatcher/am/alerts with query string splits path/query and tags is_internal_poll=true,
	//    while POST /dispatcher/am/alerts with query string remains is_internal_poll=false.
	evPoll := NormalizeRawEvent(map[string]any{
		"method":      "GET",
		"request_uri": "/dispatcher/am/alerts?silenced=false",
		"status":      200,
	}, "k3s-01", "nginx_access", now, nc)
	if evPoll.Path != "/dispatcher/am/alerts" || evPoll.QueryString != "silenced=false" || !evPoll.IsInternalPoll {
		t.Fatalf("expected GET /dispatcher/am/alerts?silenced=false to be internal poll, got path=%q qs=%q poll=%v", evPoll.Path, evPoll.QueryString, evPoll.IsInternalPoll)
	}
	evPost := NormalizeRawEvent(map[string]any{
		"method":      "POST",
		"request_uri": "/dispatcher/am/alerts?silenced=false",
		"status":      201,
	}, "k3s-01", "nginx_access", now, nc)
	if evPost.IsInternalPoll {
		t.Fatalf("expected POST /dispatcher/am/alerts to NOT be tagged is_internal_poll")
	}

	// 8. Kubernetes kube-probe User-Agent on safe read methods is tagged is_internal_poll=true,
	//    while mutating methods or traversal paths with spoofed kube-probe UA are NEVER hidden.
	evProbe := NormalizeRawEvent(map[string]any{
		"method":      "GET",
		"request_uri": "/",
		"user_agent":  "kube-probe/1.31",
		"status":      200,
	}, "k3s-01", "nginx_access", now, nc)
	if !evProbe.IsInternalPoll || evProbe.IsStatic {
		t.Fatalf("expected GET / with kube-probe UA to be internal poll, got static=%v poll=%v", evProbe.IsStatic, evProbe.IsInternalPoll)
	}
	evProbePost := NormalizeRawEvent(map[string]any{
		"method":      "POST",
		"request_uri": "/api/deploy",
		"user_agent":  "kube-probe/1.31",
		"status":      200,
	}, "k3s-01", "nginx_access", now, nc)
	if evProbePost.IsInternalPoll {
		t.Fatalf("mutating POST with kube-probe UA must NEVER be hidden as noise")
	}
	evProbeTrav := NormalizeRawEvent(map[string]any{
		"method":      "GET",
		"request_uri": "/assets/../../etc/passwd",
		"user_agent":  "kube-probe/1.31",
		"status":      404,
	}, "k3s-01", "nginx_access", now, nc)
	if evProbeTrav.IsInternalPoll || evProbeTrav.IsStatic {
		t.Fatalf("traversal probe with kube-probe UA must NEVER be hidden as noise")
	}
}
