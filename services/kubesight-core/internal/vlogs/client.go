package vlogs

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/lly-1122/kubesight/services/kubesight-core/internal/schema"
)

const (
	maxScannerLineBytes = 2 << 20 // 2 MiB per NDJSON row from VictoriaLogs
	maxErrSnippetBytes  = 512
)

// UpstreamError represents an HTTP-level or transport error returned by VictoriaLogs.
type UpstreamError struct {
	StatusCode int
	Operation  string
	Message    string
	Err        error
}

func (e *UpstreamError) Error() string {
	if e.StatusCode > 0 {
		return fmt.Sprintf("victorialogs %s failed (status=%d): %s", e.Operation, e.StatusCode, e.Message)
	}
	if e.Err != nil {
		return fmt.Sprintf("victorialogs %s failed: %v", e.Operation, e.Err)
	}
	return fmt.Sprintf("victorialogs %s failed: %s", e.Operation, e.Message)
}

func (e *UpstreamError) Unwrap() error {
	return e.Err
}

// QueryResult holds paged structured log rows returned by VictoriaLogs.
type QueryResult struct {
	Items         []schema.LogEvent
	HasMore       bool
	CompiledQuery string
}

// HitsSeries represents one time-series line/stack in the Cloudflare-style outcome chart.
type HitsSeries struct {
	Key        string            `json:"key"`
	Fields     map[string]string `json:"fields"`
	Timestamps []string          `json:"timestamps"`
	Values     []uint64          `json:"values"`
	Total      uint64            `json:"total"`
}

// HitsResult holds time-bucketed hit counts grouped by an optional field (e.g. status_class).
type HitsResult struct {
	Step          string       `json:"step"`
	GroupBy       string       `json:"group_by,omitempty"`
	Total         uint64       `json:"total"`
	Series        []HitsSeries `json:"series"`
	CompiledQuery string       `json:"compiled_query"`
}

// FacetValue holds a single Top-N value and hit count for a facet sidebar section.
type FacetValue struct {
	Value string  `json:"value"`
	Hits  uint64  `json:"hits"`
	Pct   float64 `json:"pct"`
}

// SummaryResult holds top-level KPI aggregates computed via VictoriaLogs `stats` pipe.
type SummaryResult struct {
	Total         uint64  `json:"total"`
	OK2xx         uint64  `json:"ok_2xx"`
	Redir3xx      uint64  `json:"redir_3xx"`
	Err4xx        uint64  `json:"err_4xx"`
	Err5xx        uint64  `json:"err_5xx"`
	ErrorRatePct  float64 `json:"error_rate_pct"`
	AvgLatencyMS  float64 `json:"avg_latency_ms"`
	P50LatencyMS  float64 `json:"p50_latency_ms"`
	P95LatencyMS  float64 `json:"p95_latency_ms"`
	P99LatencyMS  float64 `json:"p99_latency_ms"`
	UniqueIPs     uint64  `json:"unique_ips"`
	UniquePaths   uint64  `json:"unique_paths"`
	CompiledQuery string  `json:"compiled_query"`
}

// Client talks to an internal ClusterIP VictoriaLogs instance over HTTP.
type Client struct {
	baseURL       string
	ingestClient  *http.Client
	queryClient   *http.Client
	queryTimeout  time.Duration
	ingestTimeout time.Duration
}

// NewClient constructs a VictoriaLogs HTTP client with connection pooling and separate
// ingest/query timeout profiles.
func NewClient(baseURL string, ingestTimeout, queryTimeout time.Duration) *Client {
	if ingestTimeout <= 0 {
		ingestTimeout = 10 * time.Second
	}
	if queryTimeout <= 0 {
		queryTimeout = 15 * time.Second
	}

	transport := &http.Transport{
		MaxIdleConns:        64,
		MaxIdleConnsPerHost: 32,
		IdleConnTimeout:     90 * time.Second,
		ForceAttemptHTTP2:   false,
	}

	return &Client{
		baseURL:       strings.TrimRight(baseURL, "/"),
		ingestClient:  &http.Client{Transport: transport, Timeout: ingestTimeout},
		queryClient:   &http.Client{Transport: transport, Timeout: queryTimeout + 2*time.Second},
		queryTimeout:  queryTimeout,
		ingestTimeout: ingestTimeout,
	}
}

// Ingest writes a batch of canonical LogEvents to VictoriaLogs /insert/jsonline.
func (c *Client) Ingest(ctx context.Context, events []schema.LogEvent) error {
	if len(events) == 0 {
		return nil
	}

	var buf bytes.Buffer
	buf.Grow(len(events) * 320)
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	for i := range events {
		if err := enc.Encode(&events[i]); err != nil {
			return fmt.Errorf("encode log event[%d] to ndjson: %w", i, err)
		}
	}

	endpoint := c.baseURL + "/insert/jsonline?_stream_fields=host_id,source_type&_time_field=timestamp&_msg_field=message"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, &buf)
	if err != nil {
		return fmt.Errorf("create victorialogs ingest request: %w", err)
	}
	req.Header.Set("Content-Type", "application/x-ndjson")

	resp, err := c.ingestClient.Do(req)
	if err != nil {
		return &UpstreamError{Operation: "ingest", Err: err}
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return &UpstreamError{
			StatusCode: resp.StatusCode,
			Operation:  "ingest",
			Message:    readErrorSnippet(resp.Body),
		}
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	return nil
}

// QueryLogs fetches structured log events matching spec, sorted by _time.
func (c *Client) QueryLogs(ctx context.Context, spec QuerySpec, limit, offset int, sortAsc bool) (QueryResult, error) {
	filterExpr, err := BuildFilterExpr(spec)
	if err != nil {
		return QueryResult{}, err
	}
	if limit <= 0 {
		limit = 100
	}
	if offset < 0 {
		offset = 0
	}

	sortDir := "desc"
	if sortAsc {
		sortDir = "asc"
	}
	fullQuery := fmt.Sprintf("%s | sort by (_time %s)", filterExpr, sortDir)

	form := url.Values{}
	form.Set("query", fullQuery)
	form.Set("start", spec.Start.UTC().Format(time.RFC3339Nano))
	form.Set("end", spec.End.UTC().Format(time.RFC3339Nano))
	// Fetch limit+1 rows to compute HasMore accurately in one round trip.
	form.Set("limit", strconv.Itoa(limit+1))
	if offset > 0 {
		form.Set("offset", strconv.Itoa(offset))
	}
	form.Set("timeout", formatTimeoutSeconds(c.queryTimeout))

	resp, err := c.postForm(ctx, "/select/logsql/query", "query", form)
	if err != nil {
		return QueryResult{}, err
	}
	defer resp.Body.Close()

	items := make([]schema.LogEvent, 0, min(limit, 128))
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 64*1024), maxScannerLineBytes)

	hasMore := false
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		if len(items) >= limit {
			hasMore = true
			break
		}
		var row map[string]string
		if err := json.Unmarshal(line, &row); err != nil {
			return QueryResult{}, &UpstreamError{
				Operation: "query",
				Message:   fmt.Sprintf("decode victorialogs row: %v", err),
				Err:       err,
			}
		}
		items = append(items, schema.FromVictoriaLogsRow(row))
	}
	if err := scanner.Err(); err != nil {
		return QueryResult{}, &UpstreamError{Operation: "query", Err: err}
	}
	if hasMore {
		// Drain remaining bytes (bounded) so http.Transport can reuse the keep-alive connection.
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 8192))
	}

	return QueryResult{
		Items:         items,
		HasMore:       hasMore,
		CompiledQuery: fullQuery,
	}, nil
}

// QueryHits fetches bucketed hit counts from /select/logsql/hits for time-series charts.
func (c *Client) QueryHits(ctx context.Context, spec QuerySpec, step time.Duration, groupBy string, fieldsLimit int) (HitsResult, error) {
	if !IsAllowedGroupByField(groupBy) {
		return HitsResult{}, fmt.Errorf("unsupported group_by field %q", groupBy)
	}
	filterExpr, err := BuildFilterExpr(spec)
	if err != nil {
		return HitsResult{}, err
	}
	if fieldsLimit <= 0 || fieldsLimit > 20 {
		fieldsLimit = 8
	}

	stepStr := formatStepDuration(step)
	form := url.Values{}
	form.Set("query", filterExpr)
	form.Set("start", spec.Start.UTC().Format(time.RFC3339Nano))
	form.Set("end", spec.End.UTC().Format(time.RFC3339Nano))
	form.Set("step", stepStr)
	if groupBy != "" {
		form.Set("field", groupBy)
		form.Set("fields_limit", strconv.Itoa(fieldsLimit))
	}

	resp, err := c.postForm(ctx, "/select/logsql/hits", "hits", form)
	if err != nil {
		return HitsResult{}, err
	}
	defer resp.Body.Close()

	var raw struct {
		Hits []struct {
			Fields     map[string]string `json:"fields"`
			Timestamps []string          `json:"timestamps"`
			Values     []uint64          `json:"values"`
			Total      uint64            `json:"total"`
		} `json:"hits"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 16<<20)).Decode(&raw); err != nil {
		return HitsResult{}, &UpstreamError{Operation: "hits", Message: "decode hits response", Err: err}
	}

	series := make([]HitsSeries, 0, len(raw.Hits))
	var grandTotal uint64
	for _, h := range raw.Hits {
		key := "all"
		if groupBy != "" {
			if v, ok := h.Fields[groupBy]; ok && v != "" {
				key = v
			} else if len(h.Fields) == 0 {
				key = "other"
			}
		}
		fields := h.Fields
		if fields == nil {
			fields = map[string]string{}
		}
		timestamps := h.Timestamps
		if timestamps == nil {
			timestamps = []string{}
		}
		values := h.Values
		if values == nil {
			values = []uint64{}
		}
		series = append(series, HitsSeries{
			Key:        key,
			Fields:     fields,
			Timestamps: timestamps,
			Values:     values,
			Total:      h.Total,
		})
		grandTotal += h.Total
	}

	return HitsResult{
		Step:          stepStr,
		GroupBy:       groupBy,
		Total:         grandTotal,
		Series:        series,
		CompiledQuery: filterExpr,
	}, nil
}

// QueryFieldValues fetches exact Top-N values + hit counts for one allowlisted facet field
// via a LogsQL `stats by (<field>) count() as hits | sort by (hits desc, <field> asc) limit <N>`
// aggregation query. Unlike /select/logsql/field_values, this never drops counts to 0 on
// high-cardinality fields (such as `path` or `client_ip`) and excludes empty values cleanly.
func (c *Client) QueryFieldValues(ctx context.Context, spec QuerySpec, field string, limit int) ([]FacetValue, error) {
	field = strings.TrimSpace(field)
	if !IsAllowedFacetField(field) {
		return nil, fmt.Errorf("unsupported facet field %q", field)
	}
	filterExpr, err := BuildFilterExpr(spec)
	if err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 100 {
		limit = 15
	}

	nonEmptyClause := fmt.Sprintf(`-%s:=""`, field)
	baseFilter := nonEmptyClause
	if filterExpr != "" && filterExpr != "*" {
		baseFilter = filterExpr + " " + nonEmptyClause
	}
	statsQuery := fmt.Sprintf("%s | stats by (%s) count() as hits | sort by (hits desc, %s asc) limit %d", baseFilter, field, field, limit)

	form := url.Values{}
	form.Set("query", statsQuery)
	form.Set("start", spec.Start.UTC().Format(time.RFC3339Nano))
	form.Set("end", spec.End.UTC().Format(time.RFC3339Nano))
	form.Set("timeout", formatTimeoutSeconds(c.queryTimeout))

	resp, err := c.postForm(ctx, "/select/logsql/query", "facets", form)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 16*1024), 512*1024)

	out := make([]FacetValue, 0, min(limit, 32))
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var row map[string]any
		if err := json.Unmarshal(line, &row); err != nil {
			return nil, &UpstreamError{Operation: "facets", Message: "decode facet stats row", Err: err}
		}
		val := strings.TrimSpace(parseAnyString(row[field]))
		hits := parseAnyUint64(row["hits"])
		if val == "" || hits == 0 {
			continue
		}
		out = append(out, FacetValue{
			Value: val,
			Hits:  hits,
		})
		if len(out) >= limit {
			break
		}
	}
	if err := scanner.Err(); err != nil {
		return nil, &UpstreamError{Operation: "facets", Err: err}
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 8192))
	return out, nil
}

func parseAnyString(v any) string {
	switch t := v.(type) {
	case string:
		return t
	case float64:
		return strconv.FormatFloat(t, 'f', -1, 64)
	case json.Number:
		return t.String()
	case bool:
		return strconv.FormatBool(t)
	default:
		return ""
	}
}

// QuerySummary computes overview KPI metrics via a single VictoriaLogs `stats` pipe query.
func (c *Client) QuerySummary(ctx context.Context, spec QuerySpec) (SummaryResult, error) {
	filterExpr, err := BuildFilterExpr(spec)
	if err != nil {
		return SummaryResult{}, err
	}

	statsQuery := filterExpr + ` | stats ` +
		`count() as total, ` +
		`count() if (status_class:="2xx") as ok_2xx, ` +
		`count() if (status_class:="3xx") as redir_3xx, ` +
		`count() if (status_class:="4xx") as err_4xx, ` +
		`count() if (status_class:="5xx") as err_5xx, ` +
		`avg(latency_ms) as avg_latency_ms, ` +
		`quantile(0.5, latency_ms) as p50_latency_ms, ` +
		`quantile(0.95, latency_ms) as p95_latency_ms, ` +
		`quantile(0.99, latency_ms) as p99_latency_ms, ` +
		`count_uniq(client_ip) as unique_ips, ` +
		`count_uniq(path) as unique_paths`

	form := url.Values{}
	form.Set("query", statsQuery)
	form.Set("start", spec.Start.UTC().Format(time.RFC3339Nano))
	form.Set("end", spec.End.UTC().Format(time.RFC3339Nano))
	form.Set("timeout", formatTimeoutSeconds(c.queryTimeout))

	resp, err := c.postForm(ctx, "/select/logsql/query", "summary", form)
	if err != nil {
		return SummaryResult{}, err
	}
	defer resp.Body.Close()

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 16*1024), 256*1024)

	res := SummaryResult{CompiledQuery: statsQuery}
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var row map[string]any
		if err := json.Unmarshal(line, &row); err != nil {
			return SummaryResult{}, &UpstreamError{Operation: "summary", Message: "decode stats row", Err: err}
		}
		res.Total = parseAnyUint64(row["total"])
		res.OK2xx = parseAnyUint64(row["ok_2xx"])
		res.Redir3xx = parseAnyUint64(row["redir_3xx"])
		res.Err4xx = parseAnyUint64(row["err_4xx"])
		res.Err5xx = parseAnyUint64(row["err_5xx"])
		res.AvgLatencyMS = round2(parseAnyFloat(row["avg_latency_ms"]))
		res.P50LatencyMS = round2(parseAnyFloat(row["p50_latency_ms"]))
		res.P95LatencyMS = round2(parseAnyFloat(row["p95_latency_ms"]))
		res.P99LatencyMS = round2(parseAnyFloat(row["p99_latency_ms"]))
		res.UniqueIPs = parseAnyUint64(row["unique_ips"])
		res.UniquePaths = parseAnyUint64(row["unique_paths"])
		if res.Total > 0 {
			res.ErrorRatePct = round2(float64(res.Err4xx+res.Err5xx) * 100.0 / float64(res.Total))
		}
		break
	}
	if err := scanner.Err(); err != nil {
		return SummaryResult{}, &UpstreamError{Operation: "summary", Err: err}
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 8192))
	return res, nil
}

// QueryCount computes the exact total matching log count via a lightweight `stats count()` pipe.
// Used by /api/v1/logs/facets to avoid paying quantile() / count_uniq() overhead just for denominators.
func (c *Client) QueryCount(ctx context.Context, spec QuerySpec) (uint64, error) {
	filterExpr, err := BuildFilterExpr(spec)
	if err != nil {
		return 0, err
	}

	countQuery := filterExpr + ` | stats count() as total`

	form := url.Values{}
	form.Set("query", countQuery)
	form.Set("start", spec.Start.UTC().Format(time.RFC3339Nano))
	form.Set("end", spec.End.UTC().Format(time.RFC3339Nano))
	form.Set("timeout", formatTimeoutSeconds(c.queryTimeout))

	resp, err := c.postForm(ctx, "/select/logsql/query", "count", form)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 4*1024), 64*1024)

	var total uint64
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var row map[string]any
		if err := json.Unmarshal(line, &row); err != nil {
			return 0, &UpstreamError{Operation: "count", Message: "decode count row", Err: err}
		}
		total = parseAnyUint64(row["total"])
		break
	}
	if err := scanner.Err(); err != nil {
		return 0, &UpstreamError{Operation: "count", Err: err}
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 8192))
	return total, nil
}

// HealthCheck probes VictoriaLogs /health for readiness checks.
func (c *Client) HealthCheck(ctx context.Context) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/health", nil)
	if err != nil {
		return err
	}
	resp, err := c.ingestClient.Do(req)
	if err != nil {
		return &UpstreamError{Operation: "health", Err: err}
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1024))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return &UpstreamError{StatusCode: resp.StatusCode, Operation: "health", Message: "unhealthy"}
	}
	return nil
}

func (c *Client) postForm(ctx context.Context, path, operation string, form url.Values) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+path, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, fmt.Errorf("create victorialogs %s request: %w", operation, err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")

	resp, err := c.queryClient.Do(req)
	if err != nil {
		return nil, &UpstreamError{Operation: operation, Err: err}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		snippet := readErrorSnippet(resp.Body)
		resp.Body.Close()
		return nil, &UpstreamError{
			StatusCode: resp.StatusCode,
			Operation:  operation,
			Message:    snippet,
		}
	}
	return resp, nil
}

func readErrorSnippet(r io.Reader) string {
	b, _ := io.ReadAll(io.LimitReader(r, maxErrSnippetBytes))
	s := strings.TrimSpace(string(b))
	if s == "" {
		return "empty upstream error body"
	}
	return s
}

func formatTimeoutSeconds(d time.Duration) string {
	sec := int(math.Ceil(d.Seconds()))
	if sec < 1 {
		sec = 1
	}
	return fmt.Sprintf("%ds", sec)
}

func formatStepDuration(d time.Duration) string {
	sec := int64(d.Seconds())
	switch {
	case sec >= 3600 && sec%3600 == 0:
		return fmt.Sprintf("%dh", sec/3600)
	case sec >= 60 && sec%60 == 0:
		return fmt.Sprintf("%dm", sec/60)
	default:
		return fmt.Sprintf("%ds", max(int64(1), sec))
	}
}

func parseAnyUint64(v any) uint64 {
	switch t := v.(type) {
	case float64:
		if math.IsNaN(t) || math.IsInf(t, 0) || t < 0 {
			return 0
		}
		return uint64(t)
	case json.Number:
		if u, err := strconv.ParseUint(t.String(), 10, 64); err == nil {
			return u
		}
		if f, err := t.Float64(); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) && f >= 0 {
			return uint64(f)
		}
	case string:
		s := strings.TrimSpace(t)
		if u, err := strconv.ParseUint(s, 10, 64); err == nil {
			return u
		}
		if f, err := strconv.ParseFloat(s, 64); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) && f >= 0 {
			return uint64(f)
		}
	}
	return 0
}

func parseAnyFloat(v any) float64 {
	switch t := v.(type) {
	case float64:
		if math.IsNaN(t) || math.IsInf(t, 0) {
			return 0
		}
		return t
	case json.Number:
		if f, err := t.Float64(); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) {
			return f
		}
	case string:
		s := strings.TrimSpace(t)
		if f, err := strconv.ParseFloat(s, 64); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) {
			return f
		}
	}
	return 0
}

func round2(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return math.Round(v*100) / 100
}

// IsUpstreamError reports whether err wraps an *UpstreamError.
func IsUpstreamError(err error) (*UpstreamError, bool) {
	var ue *UpstreamError
	if errors.As(err, &ue) {
		return ue, true
	}
	return nil, false
}
