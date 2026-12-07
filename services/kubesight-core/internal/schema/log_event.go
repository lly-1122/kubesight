package schema

import (
	"encoding/json"
	"fmt"
	"math"
	"net"
	"net/netip"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
)

const (
	SchemaVersion = "v1"

	maxHostLen        = 255
	maxMethodLen      = 16
	maxPathLen        = 2048
	maxQueryStringLen = 1024
	maxUserAgentLen   = 512
	maxRefererLen     = 512
	maxRequestIDLen   = 128
	maxShortFieldLen  = 128
	maxMessageLen     = 4096
	maxAttrKeys       = 32
	maxAttrValueLen   = 1024
)

var attrKeyPattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$`)

var reservedAttrKeys = map[string]struct{}{
	"_time":            {},
	"_msg":             {},
	"_stream":          {},
	"_stream_id":       {},
	"timestamp":        {},
	"host_id":          {},
	"source_type":      {},
	"status_class":     {},
	"is_static":        {},
	"is_internal_poll": {},
}

// LogEvent is KubeSight's canonical structured log record (Schema v1).
// It is written as NDJSON to VictoriaLogs with:
//
//	_stream_fields=host_id,source_type
//	_time_field=timestamp
//	_msg_field=message
type LogEvent struct {
	Timestamp         string            `json:"timestamp"`
	HostID            string            `json:"host_id"`
	SourceType        string            `json:"source_type"`
	Host              string            `json:"host,omitempty"`
	Method            string            `json:"method,omitempty"`
	Path              string            `json:"path,omitempty"`
	QueryString       string            `json:"query_string,omitempty"`
	Status            int               `json:"status,omitempty"`
	StatusClass       string            `json:"status_class,omitempty"`
	LatencyMS         float64           `json:"latency_ms"`
	ClientIP          string            `json:"client_ip,omitempty"`
	Level             string            `json:"level"`
	Message           string            `json:"message"`
	BytesSent         int64             `json:"bytes_sent,omitempty"`
	UserAgent         string            `json:"user_agent,omitempty"`
	Referer           string            `json:"referer,omitempty"`
	RequestID         string            `json:"request_id,omitempty"`
	Protocol          string            `json:"protocol,omitempty"`
	UpstreamAddr      string            `json:"upstream_addr,omitempty"`
	UpstreamStatus    string            `json:"upstream_status,omitempty"`
	UpstreamLatencyMS float64           `json:"upstream_latency_ms,omitempty"`
	Country           string            `json:"country,omitempty"`
	CacheStatus       string            `json:"cache_status,omitempty"`
	Service           string            `json:"service,omitempty"`
	IsStatic          bool              `json:"is_static"`
	IsInternalPoll    bool              `json:"is_internal_poll"`
	Attrs             map[string]string `json:"attrs,omitempty"`
}

// NormalizeRawEvent transforms an arbitrary incoming JSON object (from Vector, Nginx JSON,
// or custom collectors) into a Canonical Schema v1 LogEvent.
//
// Security guarantee: hostID and sourceType are authoritative server-enforced values;
// any host_id or source_type inside raw is ignored/overwritten.
func NormalizeRawEvent(
	raw map[string]any,
	hostID string,
	sourceType string,
	now time.Time,
	nc *NoiseClassifier,
) LogEvent {
	ts := parseTimestamp(firstNonNil(raw, "timestamp", "@timestamp", "time", "time_iso8601", "datetime", "msec"), now)

	host := normalizeHost(firstString(raw, "host", "http_host", "server_name", "clientRequestHTTPHost"))
	method := strings.ToUpper(sanitizeString(firstString(raw, "method", "request_method", "http_method", "clientRequestHTTPMethodName"), maxMethodLen))
	protocol := sanitizeString(firstString(raw, "protocol", "server_protocol"), maxShortFieldLen)

	rawPath := firstString(raw, "path", "uri", "clientRequestPath")
	rawReqURI := firstString(raw, "request_uri")
	queryString := firstString(raw, "query_string", "args")

	// Fallback: parse standard Nginx `$request` line e.g. "GET /api/v1/test?a=1 HTTP/1.1".
	if (method == "" || (rawPath == "" && rawReqURI == "")) && firstString(raw, "request") != "" {
		reqLine := strings.TrimSpace(firstString(raw, "request"))
		parts := strings.Fields(reqLine)
		if len(parts) >= 2 {
			if method == "" {
				method = strings.ToUpper(sanitizeString(parts[0], maxMethodLen))
			}
			if rawPath == "" && rawReqURI == "" {
				rawReqURI = parts[1]
			}
			if protocol == "" && len(parts) >= 3 {
				protocol = sanitizeString(parts[2], maxShortFieldLen)
			}
		}
	}

	if rawPath == "" {
		rawPath = rawReqURI
	}
	cleanPath, splitQS := splitPathAndQuery(rawPath)
	if queryString == "" && splitQS != "" {
		queryString = splitQS
	} else if queryString == "" && rawReqURI != "" {
		_, uriQS := splitPathAndQuery(rawReqURI)
		queryString = uriQS
	}
	cleanPath = sanitizeString(cleanPath, maxPathLen)
	queryString = sanitizeString(queryString, maxQueryStringLen)

	status := clampInt(parseInt(firstNonNil(raw, "status", "status_code", "edgeResponseStatus")), 0, 999)
	statusClass := DeriveStatusClass(status)

	latencyMS, hasLatency := parseFloat(firstNonNil(raw, "latency_ms", "duration_ms"))
	if !hasLatency {
		if reqSec, ok := parseNginxSecondsSum(firstNonNil(raw, "request_time")); ok {
			latencyMS = reqSec * 1000.0
			hasLatency = true
		}
	}
	if !hasLatency || latencyMS < 0 || math.IsNaN(latencyMS) || math.IsInf(latencyMS, 0) {
		latencyMS = 0
	}
	latencyMS = round3(latencyMS)

	upstreamLatencyMS, hasUpLat := parseFloat(firstNonNil(raw, "upstream_latency_ms"))
	if !hasUpLat {
		if upSec, ok := parseNginxSecondsSum(firstNonNil(raw, "upstream_response_time")); ok {
			upstreamLatencyMS = upSec * 1000.0
			hasUpLat = true
		}
	}
	if !hasUpLat || upstreamLatencyMS < 0 || math.IsNaN(upstreamLatencyMS) || math.IsInf(upstreamLatencyMS, 0) {
		upstreamLatencyMS = 0
	}
	upstreamLatencyMS = round3(upstreamLatencyMS)

	clientIP := normalizeClientIP(
		firstString(raw, "cf_connecting_ip"),
		firstString(raw, "http_cf_connecting_ip"),
		firstString(raw, "client_ip"),
		firstString(raw, "clientIP"),
		firstString(raw, "x_forwarded_for"),
		firstString(raw, "http_x_forwarded_for"),
		firstString(raw, "x_real_ip"),
		firstString(raw, "http_x_real_ip"),
		firstString(raw, "remote_addr"),
		firstString(raw, "remote_ip"),
	)

	bytesSent := parseInt64(firstNonNil(raw, "bytes_sent", "body_bytes_sent"))
	if bytesSent < 0 {
		bytesSent = 0
	}

	level := normalizeLevel(firstString(raw, "level", "severity"), status)
	message := sanitizeMessage(firstString(raw, "message", "msg", "_msg"), maxMessageLen)
	if message == "" {
		message = synthesizeMessage(method, cleanPath, status, latencyMS)
	}

	userAgent := sanitizeString(firstString(raw, "user_agent", "http_user_agent"), maxUserAgentLen)
	isStatic, isInternalPoll := nc.ClassifyWithUA(method, cleanPath, userAgent)

	ev := LogEvent{
		Timestamp:         ts.UTC().Format(time.RFC3339Nano),
		HostID:            hostID,
		SourceType:        sourceType,
		Host:              host,
		Method:            method,
		Path:              cleanPath,
		QueryString:       queryString,
		Status:            status,
		StatusClass:       statusClass,
		LatencyMS:         latencyMS,
		ClientIP:          clientIP,
		Level:             level,
		Message:           message,
		BytesSent:         bytesSent,
		UserAgent:         userAgent,
		Referer:           sanitizeString(firstString(raw, "referer", "http_referer"), maxRefererLen),
		RequestID:         sanitizeString(firstString(raw, "request_id", "ray_id", "rayName"), maxRequestIDLen),
		Protocol:          protocol,
		UpstreamAddr:      sanitizeString(firstString(raw, "upstream_addr"), maxShortFieldLen),
		UpstreamStatus:    sanitizeString(firstString(raw, "upstream_status", "originResponseStatus"), maxShortFieldLen),
		UpstreamLatencyMS: upstreamLatencyMS,
		Country:           strings.ToUpper(sanitizeString(firstString(raw, "country", "clientCountryName", "cf_ipcountry"), 16)),
		CacheStatus:       sanitizeString(firstString(raw, "cache_status", "cacheStatus"), 32),
		Service:           sanitizeString(firstString(raw, "service", "app"), maxShortFieldLen),
		IsStatic:          isStatic,
		IsInternalPoll:    isInternalPoll,
		Attrs:             extractAttrs(raw["attrs"]),
	}

	return ev
}

// FromVictoriaLogsRow converts a flat string-valued JSON row returned by VictoriaLogs
// /select/logsql/query back into a strongly-typed Canonical LogEvent.
func FromVictoriaLogsRow(row map[string]string) LogEvent {
	ts := row["_time"]
	if ts == "" {
		ts = row["timestamp"]
	}
	msg := row["_msg"]
	if msg == "" {
		msg = row["message"]
	}

	status, _ := strconv.Atoi(strings.TrimSpace(row["status"]))
	statusClass := row["status_class"]
	if statusClass == "" && status > 0 {
		statusClass = DeriveStatusClass(status)
	}

	latencyMS, _ := parseSafeFloatString(row["latency_ms"])
	upstreamLatMS, _ := parseSafeFloatString(row["upstream_latency_ms"])
	bytesSent, _ := strconv.ParseInt(strings.TrimSpace(row["bytes_sent"]), 10, 64)
	isStatic, _ := strconv.ParseBool(strings.TrimSpace(row["is_static"]))
	isInternalPoll, _ := strconv.ParseBool(strings.TrimSpace(row["is_internal_poll"]))

	level := row["level"]
	if level == "" {
		level = normalizeLevel("", status)
	}

	var attrs map[string]string
	for k, v := range row {
		if strings.HasPrefix(k, "attrs.") {
			sub := strings.TrimPrefix(k, "attrs.")
			if sub != "" {
				if attrs == nil {
					attrs = make(map[string]string)
				}
				attrs[sub] = v
			}
		}
	}

	return LogEvent{
		Timestamp:         ts,
		HostID:            row["host_id"],
		SourceType:        row["source_type"],
		Host:              row["host"],
		Method:            row["method"],
		Path:              row["path"],
		QueryString:       row["query_string"],
		Status:            status,
		StatusClass:       statusClass,
		LatencyMS:         round3(latencyMS),
		ClientIP:          row["client_ip"],
		Level:             level,
		Message:           msg,
		BytesSent:         bytesSent,
		UserAgent:         row["user_agent"],
		Referer:           row["referer"],
		RequestID:         row["request_id"],
		Protocol:          row["protocol"],
		UpstreamAddr:      row["upstream_addr"],
		UpstreamStatus:    row["upstream_status"],
		UpstreamLatencyMS: round3(upstreamLatMS),
		Country:           row["country"],
		CacheStatus:       row["cache_status"],
		Service:           row["service"],
		IsStatic:          isStatic,
		IsInternalPoll:    isInternalPoll,
		Attrs:             attrs,
	}
}

// DeriveStatusClass maps an HTTP status code to 1xx/2xx/3xx/4xx/5xx/other.
func DeriveStatusClass(status int) string {
	switch {
	case status >= 100 && status < 200:
		return "1xx"
	case status >= 200 && status < 300:
		return "2xx"
	case status >= 300 && status < 400:
		return "3xx"
	case status >= 400 && status < 500:
		return "4xx"
	case status >= 500 && status < 600:
		return "5xx"
	case status > 0:
		return "other"
	default:
		return ""
	}
}

func normalizeLevel(raw string, status int) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "debug", "trace":
		return "debug"
	case "info", "notice":
		return "info"
	case "warn", "warning":
		return "warn"
	case "error", "err":
		return "error"
	case "fatal", "crit", "critical", "alert", "emerg":
		return "fatal"
	}
	switch {
	case status >= 500:
		return "error"
	case status >= 400:
		return "warn"
	default:
		return "info"
	}
}

func synthesizeMessage(method, reqPath string, status int, latencyMS float64) string {
	if method != "" || reqPath != "" || status > 0 {
		if reqPath == "" {
			reqPath = "/"
		}
		if method == "" {
			method = "-"
		}
		return fmt.Sprintf("%s %s %d %.1fms", method, reqPath, status, latencyMS)
	}
	return "-"
}

func splitPathAndQuery(raw string) (string, string) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", ""
	}
	if idx := strings.IndexByte(raw, '?'); idx >= 0 {
		return raw[:idx], raw[idx+1:]
	}
	return raw, ""
}

const maxXFFHops = 16

func normalizeHost(raw string) string {
	s := sanitizeString(raw, maxHostLen)
	if s == "" {
		return ""
	}
	// Bare IPv6 address (e.g. "2001:db8::1"): return canonical unmapped form untouched.
	if addr, err := netip.ParseAddr(s); err == nil {
		return addr.Unmap().String()
	}
	// Bracketed IPv6 without port (e.g. "[2001:db8::1]").
	if strings.HasPrefix(s, "[") && strings.HasSuffix(s, "]") {
		inner := s[1 : len(s)-1]
		if addr, err := netip.ParseAddr(inner); err == nil {
			return addr.Unmap().String()
		}
	}
	// host:port or [ipv6]:port -> strip valid port suffix.
	if h, port, err := net.SplitHostPort(s); err == nil && port != "" {
		if _, pErr := strconv.Atoi(port); pErr == nil {
			s = h
			if addr, aErr := netip.ParseAddr(s); aErr == nil {
				return addr.Unmap().String()
			}
		}
	}
	s = strings.TrimSuffix(strings.ToLower(strings.TrimSpace(s)), ".")
	return sanitizeString(s, maxHostLen)
}

func normalizeClientIP(candidates ...string) string {
	for _, c := range candidates {
		c = strings.TrimSpace(c)
		if c == "" || c == "-" {
			continue
		}
		// Handle comma-separated X-Forwarded-For chains (bounded to maxXFFHops):
		// pick the first hop that parses as a valid IP/AddrPort.
		hops := strings.Split(c, ",")
		limit := min(len(hops), maxXFFHops)
		for i := 0; i < limit; i++ {
			hop := strings.TrimSpace(hops[i])
			if hop == "" || hop == "-" {
				continue
			}
			if strings.HasPrefix(hop, "[") && strings.HasSuffix(hop, "]") {
				if addr, err := netip.ParseAddr(hop[1 : len(hop)-1]); err == nil {
					return addr.Unmap().String()
				}
			}
			if addr, err := netip.ParseAddr(hop); err == nil {
				return addr.Unmap().String()
			}
			if ap, err := netip.ParseAddrPort(hop); err == nil {
				return ap.Addr().Unmap().String()
			}
			if host, _, err := net.SplitHostPort(hop); err == nil {
				if addr, err := netip.ParseAddr(host); err == nil {
					return addr.Unmap().String()
				}
			}
		}
	}
	return ""
}

func parseTimestamp(val any, fallback time.Time) time.Time {
	if fallback.IsZero() {
		fallback = time.Now().UTC()
	}
	if val == nil {
		return fallback.UTC()
	}

	switch v := val.(type) {
	case string:
		s := strings.TrimSpace(v)
		if s == "" {
			return fallback.UTC()
		}
		for _, layout := range []string{
			time.RFC3339Nano,
			time.RFC3339,
			"2006-01-02T15:04:05-0700",
			"2006-01-02 15:04:05.999999999Z07:00",
			"2006-01-02 15:04:05Z07:00",
			"2006-01-02 15:04:05",
		} {
			if t, err := time.Parse(layout, s); err == nil {
				return t.UTC()
			}
		}
		if f, err := strconv.ParseFloat(s, 64); err == nil {
			return epochFloatToTime(f, fallback)
		}
	case json.Number:
		if f, err := v.Float64(); err == nil {
			return epochFloatToTime(f, fallback)
		}
	case float64:
		return epochFloatToTime(v, fallback)
	case int64:
		return epochFloatToTime(float64(v), fallback)
	case int:
		return epochFloatToTime(float64(v), fallback)
	}
	return fallback.UTC()
}

func epochFloatToTime(f float64, fallback time.Time) time.Time {
	if math.IsNaN(f) || math.IsInf(f, 0) || f <= 0 {
		return fallback.UTC()
	}
	// Distinguish nanoseconds / milliseconds / seconds heuristically.
	switch {
	case f >= 1e17:
		return time.Unix(0, int64(f)).UTC()
	case f >= 1e11:
		sec := int64(f / 1000)
		nsec := int64(math.Round((f - float64(sec)*1000) * 1e6))
		return time.Unix(sec, nsec).UTC()
	default:
		sec, frac := math.Modf(f)
		return time.Unix(int64(sec), int64(math.Round(frac*1e9))).UTC()
	}
}

func extractAttrs(val any) map[string]string {
	m, ok := val.(map[string]any)
	if !ok || len(m) == 0 {
		return nil
	}
	out := make(map[string]string)
	for k, v := range m {
		if len(out) >= maxAttrKeys {
			break
		}
		k = strings.TrimSpace(k)
		if !attrKeyPattern.MatchString(k) {
			continue
		}
		if _, reserved := reservedAttrKeys[strings.ToLower(k)]; reserved {
			continue
		}
		strVal := anyToString(v)
		strVal = sanitizeString(strVal, maxAttrValueLen)
		if strVal != "" {
			out[k] = strVal
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func firstNonNil(m map[string]any, keys ...string) any {
	for _, k := range keys {
		if v, ok := m[k]; ok && v != nil {
			if s, isStr := v.(string); isStr {
				trimmed := strings.TrimSpace(s)
				if trimmed == "" || trimmed == "-" {
					continue
				}
			}
			return v
		}
	}
	return nil
}

func firstString(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if v, ok := m[k]; ok && v != nil {
			s := strings.TrimSpace(anyToString(v))
			if s != "" && s != "-" {
				return s
			}
		}
	}
	return ""
}

func anyToString(v any) string {
	switch t := v.(type) {
	case string:
		return t
	case json.Number:
		return t.String()
	case float64:
		return strconv.FormatFloat(t, 'f', -1, 64)
	case int:
		return strconv.Itoa(t)
	case int64:
		return strconv.FormatInt(t, 10)
	case bool:
		return strconv.FormatBool(t)
	default:
		return ""
	}
}

func parseInt(v any) int {
	switch t := v.(type) {
	case int:
		return t
	case int64:
		return int(t)
	case float64:
		if math.IsNaN(t) || math.IsInf(t, 0) {
			return 0
		}
		return int(math.Round(t))
	case json.Number:
		if i, err := t.Int64(); err == nil {
			return int(i)
		}
		if f, err := t.Float64(); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) {
			return int(math.Round(f))
		}
	case string:
		s := strings.TrimSpace(t)
		if i, err := strconv.Atoi(s); err == nil {
			return i
		}
	}
	return 0
}

func parseInt64(v any) int64 {
	switch t := v.(type) {
	case int:
		return int64(t)
	case int64:
		return t
	case float64:
		if math.IsNaN(t) || math.IsInf(t, 0) {
			return 0
		}
		return int64(math.Round(t))
	case json.Number:
		if i, err := t.Int64(); err == nil {
			return i
		}
		if f, err := t.Float64(); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) {
			return int64(math.Round(f))
		}
	case string:
		if i, err := strconv.ParseInt(strings.TrimSpace(t), 10, 64); err == nil {
			return i
		}
	}
	return 0
}

func parseFloat(v any) (float64, bool) {
	switch t := v.(type) {
	case float64:
		if math.IsNaN(t) || math.IsInf(t, 0) {
			return 0, false
		}
		return t, true
	case int:
		return float64(t), true
	case int64:
		return float64(t), true
	case json.Number:
		if f, err := t.Float64(); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) {
			return f, true
		}
	case string:
		return parseSafeFloatString(t)
	}
	return 0, false
}

// parseNginxSecondsSum handles single values ("0.012") and Nginx upstream retry chains ("0.002, 0.015" or "0.002 : 0.015").
func parseNginxSecondsSum(v any) (float64, bool) {
	if f, ok := parseFloat(v); ok {
		return f, true
	}
	s, ok := v.(string)
	if !ok {
		return 0, false
	}
	parts := strings.FieldsFunc(s, func(r rune) bool {
		return r == ',' || r == ':' || unicode.IsSpace(r)
	})
	var sum float64
	found := false
	for _, p := range parts {
		if p == "" || p == "-" {
			continue
		}
		if f, ok := parseSafeFloatString(p); ok && f >= 0 {
			sum += f
			found = true
		}
	}
	return sum, found
}

func parseSafeFloatString(s string) (float64, bool) {
	s = strings.TrimSpace(s)
	if s == "" || s == "-" {
		return 0, false
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
		return 0, false
	}
	return f, true
}

func sanitizeString(s string, maxLen int) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	var b strings.Builder
	b.Grow(min(len(s), maxLen))
	count := 0
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			continue
		}
		if count >= maxLen {
			break
		}
		b.WriteRune(r)
		count++
	}
	return strings.TrimSpace(b.String())
}

func sanitizeMessage(s string, maxLen int) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	var b strings.Builder
	b.Grow(min(len(s), maxLen))
	count := 0
	for _, r := range s {
		if r == '\r' || r == '\n' || r == '\t' {
			r = ' '
		} else if r < 0x20 || r == 0x7f {
			continue
		}
		if count >= maxLen {
			break
		}
		b.WriteRune(r)
		count++
	}
	return strings.TrimSpace(b.String())
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func round3(v float64) float64 {
	return math.Round(v*1000) / 1000
}
