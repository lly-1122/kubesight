package query

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/lly-1122/kubesight/services/kubesight-core/internal/schema"
	"github.com/lly-1122/kubesight/services/kubesight-core/internal/vlogs"
)

const (
	maxQueryBodyBytes  = 64 << 10 // 64 KiB
	defaultQueryLimit  = 100
	maxQueryOffset     = 100000
	defaultFacetLimit  = 15
	maxFacetLimit      = 50
	maxFacetFieldCount = 10
	facetConcurrency   = 4
)

var defaultFacetFields = []string{
	"path",
	"status_class",
	"method",
	"host",
	"client_ip",
	"host_id",
	"source_type",
}

// LogReader abstracts VictoriaLogs read operations for clean unit testing.
type LogReader interface {
	QueryLogs(ctx context.Context, spec vlogs.QuerySpec, limit, offset int, sortAsc bool) (vlogs.QueryResult, error)
	QueryHits(ctx context.Context, spec vlogs.QuerySpec, step time.Duration, groupBy string, fieldsLimit int) (vlogs.HitsResult, error)
	QueryFieldValues(ctx context.Context, spec vlogs.QuerySpec, field string, limit int) ([]vlogs.FacetValue, error)
	QuerySummary(ctx context.Context, spec vlogs.QuerySpec) (vlogs.SummaryResult, error)
	QueryCount(ctx context.Context, spec vlogs.QuerySpec) (uint64, error)
}

// Options configures query guardrails.
type Options struct {
	MaxLimit     int
	MaxRange     time.Duration
	QueryTimeout time.Duration
}

// LogQueryRequest is the shared JSON/query-string contract accepted by /query, /hits, /facets, /summary.
type LogQueryRequest struct {
	Start               string              `json:"start"`
	End                 string              `json:"end"`
	HostIDs             []string            `json:"host_ids"`
	SourceTypes         []string            `json:"source_types"`
	Hosts               []string            `json:"hosts"`
	Methods             []string            `json:"methods"`
	StatusClasses       []string            `json:"status_classes"`
	Statuses            []int               `json:"statuses"`
	Levels              []string            `json:"levels"`
	ClientIPs           []string            `json:"client_ips"`
	PathPrefix          string              `json:"path_prefix"`
	PathExact           string              `json:"path_exact"`
	ExcludePaths        []string            `json:"exclude_paths"`
	MinLatencyMS        *float64            `json:"min_latency_ms"`
	MaxLatencyMS        *float64            `json:"max_latency_ms"`
	Search              string              `json:"search"`
	ExcludeStatic       bool                `json:"exclude_static"`
	ExcludeInternalPoll bool                `json:"exclude_internal_poll"`
	Filters             []vlogs.FieldFilter `json:"filters"`

	// Pagination & ordering (/query)
	Limit  int    `json:"limit"`
	Offset int    `json:"offset"`
	Sort   string `json:"sort"` // "desc" (default) or "asc"

	// Histogram options (/hits)
	Step        string `json:"step"`
	GroupBy     string `json:"group_by"`
	FieldsLimit int    `json:"fields_limit"`

	// Facet options (/facets)
	Fields     []string `json:"fields"`
	FacetLimit int      `json:"facet_limit"`
}

// FacetGroup represents one collapsible section in the Cloudflare-style left facet rail.
type FacetGroup struct {
	Field  string             `json:"field"`
	Values []vlogs.FacetValue `json:"values"`
}

// Handler serves the Log Insights BFF endpoints (/api/v1/logs/*).
type Handler struct {
	reader          LogReader
	noiseClassifier *schema.NoiseClassifier
	logger          *slog.Logger
	opts            Options
	nowFn           func() time.Time
}

// NewHandler creates a Log Insights query BFF handler.
func NewHandler(reader LogReader, noiseClassifier *schema.NoiseClassifier, logger *slog.Logger, opts Options) *Handler {
	if opts.MaxLimit <= 0 {
		opts.MaxLimit = 1000
	}
	if opts.MaxRange <= 0 {
		opts.MaxRange = 30 * 24 * time.Hour
	}
	if opts.QueryTimeout <= 0 {
		opts.QueryTimeout = 15 * time.Second
	}
	if logger == nil {
		logger = slog.Default()
	}
	if noiseClassifier == nil {
		noiseClassifier = schema.NewNoiseClassifier(schema.NoiseConfig{})
	}
	return &Handler{
		reader:          reader,
		noiseClassifier: noiseClassifier,
		logger:          logger,
		opts:            opts,
		nowFn:           time.Now,
	}
}

// WithClock overrides the clock used for resolving relative time ranges (for deterministic tests).
func (h *Handler) WithClock(fn func() time.Time) *Handler {
	if fn != nil {
		h.nowFn = fn
	}
	return h
}

// HandleQuery handles GET/POST /api/v1/logs/query.
func (h *Handler) HandleQuery(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	req, spec, ok := h.parseAndValidate(w, r)
	if !ok {
		return
	}

	limit := req.Limit
	if limit <= 0 {
		limit = defaultQueryLimit
	}
	if limit > h.opts.MaxLimit {
		limit = h.opts.MaxLimit
	}
	if req.Offset < 0 || req.Offset > maxQueryOffset {
		writeJSONError(w, http.StatusBadRequest, "invalid_offset", fmt.Sprintf("offset must be between 0 and %d", maxQueryOffset))
		return
	}
	sortAsc := false
	switch strings.ToLower(strings.TrimSpace(req.Sort)) {
	case "", "desc":
		sortAsc = false
	case "asc":
		sortAsc = true
	default:
		writeJSONError(w, http.StatusBadRequest, "invalid_sort", "sort must be 'desc' or 'asc'")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), h.opts.QueryTimeout)
	defer cancel()

	res, err := h.reader.QueryLogs(ctx, spec, limit, req.Offset, sortAsc)
	if err != nil {
		h.handleQueryError(w, "query", err)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"items":          res.Items,
		"count":          len(res.Items),
		"has_more":       res.HasMore,
		"limit":          limit,
		"offset":         req.Offset,
		"start":          spec.Start.Format(time.RFC3339Nano),
		"end":            spec.End.Format(time.RFC3339Nano),
		"compiled_query": res.CompiledQuery,
		"duration_ms":    elapsedMS(started),
	})
}

// HandleHits handles GET/POST /api/v1/logs/hits for time-series charts.
func (h *Handler) HandleHits(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	req, spec, ok := h.parseAndValidate(w, r)
	if !ok {
		return
	}

	groupBy := strings.TrimSpace(req.GroupBy)
	if groupBy == "" {
		groupBy = "status_class"
	}
	if groupBy == "none" {
		groupBy = ""
	}
	if !vlogs.IsAllowedGroupByField(groupBy) {
		writeJSONError(w, http.StatusBadRequest, "invalid_group_by", fmt.Sprintf("unsupported group_by field %q", groupBy))
		return
	}

	step, err := vlogs.ResolveStep(req.Step, spec.Start, spec.End)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid_step", err.Error())
		return
	}

	fieldsLimit := req.FieldsLimit
	if fieldsLimit <= 0 {
		fieldsLimit = 8
	}
	if fieldsLimit > 20 {
		fieldsLimit = 20
	}

	ctx, cancel := context.WithTimeout(r.Context(), h.opts.QueryTimeout)
	defer cancel()

	res, err := h.reader.QueryHits(ctx, spec, step, groupBy, fieldsLimit)
	if err != nil {
		h.handleQueryError(w, "hits", err)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"step":           res.Step,
		"group_by":       res.GroupBy,
		"total":          res.Total,
		"series":         res.Series,
		"start":          spec.Start.Format(time.RFC3339Nano),
		"end":            spec.End.Format(time.RFC3339Nano),
		"compiled_query": res.CompiledQuery,
		"duration_ms":    elapsedMS(started),
	})
}

// HandleFacets handles GET/POST /api/v1/logs/facets for Cloudflare-style left sidebar rankings.
func (h *Handler) HandleFacets(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	req, spec, ok := h.parseAndValidate(w, r)
	if !ok {
		return
	}

	fields := req.Fields
	if len(fields) == 0 {
		fields = defaultFacetFields
	}
	if len(fields) > maxFacetFieldCount {
		writeJSONError(w, http.StatusBadRequest, "too_many_fields", fmt.Sprintf("at most %d facet fields may be requested at once", maxFacetFieldCount))
		return
	}
	cleanedFields := make([]string, 0, len(fields))
	seen := make(map[string]struct{}, len(fields))
	for _, f := range fields {
		f = strings.TrimSpace(f)
		if f == "" {
			continue
		}
		if !vlogs.IsAllowedFacetField(f) {
			writeJSONError(w, http.StatusBadRequest, "invalid_facet_field", fmt.Sprintf("unsupported facet field %q", f))
			return
		}
		if _, dup := seen[f]; !dup {
			seen[f] = struct{}{}
			cleanedFields = append(cleanedFields, f)
		}
	}
	if len(cleanedFields) == 0 {
		cleanedFields = defaultFacetFields
	}

	facetLimit := req.FacetLimit
	if facetLimit <= 0 {
		facetLimit = defaultFacetLimit
	}
	if facetLimit > maxFacetLimit {
		facetLimit = maxFacetLimit
	}

	ctx, cancel := context.WithTimeout(r.Context(), h.opts.QueryTimeout)
	defer cancel()
	groupCtx, groupCancel := context.WithCancel(ctx)
	defer groupCancel()

	groups := make([]FacetGroup, len(cleanedFields))
	var totalHits uint64

	var (
		wg       sync.WaitGroup
		mu       sync.Mutex
		firstErr error
		sem      = make(chan struct{}, facetConcurrency)
	)

	recordErr := func(err error) {
		mu.Lock()
		if firstErr == nil {
			firstErr = err
			groupCancel()
		}
		mu.Unlock()
	}

	// Fetch exact total hits via lightweight `stats count()` so percentages match Cloudflare semantics
	// (percentage of ALL matching logs) without paying quantile() / count_uniq() cost.
	wg.Add(1)
	go func() {
		defer wg.Done()
		select {
		case sem <- struct{}{}:
			defer func() { <-sem }()
		case <-groupCtx.Done():
			return
		}
		total, err := h.reader.QueryCount(groupCtx, spec)
		if err != nil {
			recordErr(err)
			return
		}
		mu.Lock()
		totalHits = total
		mu.Unlock()
	}()

	for idx, field := range cleanedFields {
		wg.Add(1)
		go func(i int, f string) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-groupCtx.Done():
				return
			}

			vals, err := h.reader.QueryFieldValues(groupCtx, spec, f, facetLimit)
			if err != nil {
				recordErr(err)
				return
			}
			groups[i] = FacetGroup{Field: f, Values: vals}
		}(idx, field)
	}

	wg.Wait()
	if firstErr != nil {
		h.handleQueryError(w, "facets", firstErr)
		return
	}

	// Populate percentages strictly against totalHits (exact summary total for the current filter,
	// never the Top-N sum) and clamp to 100% to guard against millisecond live-ingest races.
	for gi := range groups {
		if groups[gi].Values == nil {
			groups[gi].Values = []vlogs.FacetValue{}
		}
		if totalHits == 0 {
			continue
		}
		for vi := range groups[gi].Values {
			hits := groups[gi].Values[vi].Hits
			pct := math.Round(float64(hits)*10000.0/float64(totalHits)) / 100.0
			if hits < totalHits && pct >= 100.0 {
				pct = 99.99
			} else if pct > 100.0 {
				pct = 100.0
			}
			groups[gi].Values[vi].Pct = pct
		}
	}

	compiledFilter, _ := vlogs.BuildFilterExpr(spec)
	writeJSON(w, http.StatusOK, map[string]any{
		"total_hits":     totalHits,
		"facets":         groups,
		"start":          spec.Start.Format(time.RFC3339Nano),
		"end":            spec.End.Format(time.RFC3339Nano),
		"compiled_query": compiledFilter,
		"duration_ms":    elapsedMS(started),
	})
}

// HandleSummary handles GET/POST /api/v1/logs/summary for top KPI cards.
func (h *Handler) HandleSummary(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	_, spec, ok := h.parseAndValidate(w, r)
	if !ok {
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), h.opts.QueryTimeout)
	defer cancel()

	res, err := h.reader.QuerySummary(ctx, spec)
	if err != nil {
		h.handleQueryError(w, "summary", err)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"total":          res.Total,
		"ok_2xx":         res.OK2xx,
		"redir_3xx":      res.Redir3xx,
		"err_4xx":        res.Err4xx,
		"err_5xx":        res.Err5xx,
		"error_rate_pct": res.ErrorRatePct,
		"avg_latency_ms": res.AvgLatencyMS,
		"p50_latency_ms": res.P50LatencyMS,
		"p95_latency_ms": res.P95LatencyMS,
		"p99_latency_ms": res.P99LatencyMS,
		"unique_ips":     res.UniqueIPs,
		"unique_paths":   res.UniquePaths,
		"start":          spec.Start.Format(time.RFC3339Nano),
		"end":            spec.End.Format(time.RFC3339Nano),
		"compiled_query": res.CompiledQuery,
		"duration_ms":    elapsedMS(started),
	})
}

// HandleSchema handles GET /api/v1/logs/schema, returning schema v1 metadata and noise rules.
func (h *Handler) HandleSchema(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		writeJSONError(w, http.StatusMethodNotAllowed, "method_not_allowed", "only GET is supported on /api/v1/logs/schema")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"schema_version":      schema.SchemaVersion,
		"stream_fields":       []string{"host_id", "source_type"},
		"filterable_fields":   vlogs.AllowedFilterFields,
		"facet_fields":        vlogs.AllowedFacetFields,
		"group_by_fields":     vlogs.AllowedGroupByFields,
		"filter_operators":    []string{"eq", "neq", "prefix", "not_prefix", "contains", "not_contains", "in", "not_in"},
		"default_facets":      defaultFacetFields,
		"default_noise_rules": h.noiseClassifier.RulesSnapshot(),
		"limits": map[string]any{
			"max_query_limit":     h.opts.MaxLimit,
			"max_query_offset":    maxQueryOffset,
			"max_query_range_sec": int64(h.opts.MaxRange.Seconds()),
			"max_facet_limit":     maxFacetLimit,
		},
	})
}

func (h *Handler) parseAndValidate(w http.ResponseWriter, r *http.Request) (LogQueryRequest, vlogs.QuerySpec, bool) {
	var req LogQueryRequest
	switch r.Method {
	case http.MethodGet:
		var err error
		req, err = parseFromQueryParams(r)
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid_query_params", err.Error())
			return LogQueryRequest{}, vlogs.QuerySpec{}, false
		}
	case http.MethodPost:
		if r.Body != nil {
			raw, err := io.ReadAll(io.LimitReader(r.Body, maxQueryBodyBytes+1))
			if err != nil {
				writeJSONError(w, http.StatusBadRequest, "read_error", "failed to read query body")
				return LogQueryRequest{}, vlogs.QuerySpec{}, false
			}
			if len(raw) > maxQueryBodyBytes {
				writeJSONError(w, http.StatusRequestEntityTooLarge, "payload_too_large", "query body exceeds 64KiB limit")
				return LogQueryRequest{}, vlogs.QuerySpec{}, false
			}
			if len(strings.TrimSpace(string(raw))) > 0 {
				dec := json.NewDecoder(strings.NewReader(string(raw)))
				dec.DisallowUnknownFields()
				if err := dec.Decode(&req); err != nil {
					writeJSONError(w, http.StatusBadRequest, "invalid_json", fmt.Sprintf("invalid query JSON: %v", err))
					return LogQueryRequest{}, vlogs.QuerySpec{}, false
				}
				var trailing any
				if err := dec.Decode(&trailing); !errors.Is(err, io.EOF) {
					writeJSONError(w, http.StatusBadRequest, "invalid_json", "unexpected trailing data after query JSON")
					return LogQueryRequest{}, vlogs.QuerySpec{}, false
				}
			}
		}
	default:
		w.Header().Set("Allow", "GET, POST")
		writeJSONError(w, http.StatusMethodNotAllowed, "method_not_allowed", "only GET and POST are supported")
		return LogQueryRequest{}, vlogs.QuerySpec{}, false
	}

	start, end, err := vlogs.ParseTimeWindow(req.Start, req.End, h.nowFn(), h.opts.MaxRange)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid_time_range", err.Error())
		return LogQueryRequest{}, vlogs.QuerySpec{}, false
	}

	spec := vlogs.QuerySpec{
		Start:               start,
		End:                 end,
		HostIDs:             req.HostIDs,
		SourceTypes:         req.SourceTypes,
		Hosts:               req.Hosts,
		Methods:             req.Methods,
		StatusClasses:       req.StatusClasses,
		Statuses:            req.Statuses,
		Levels:              req.Levels,
		ClientIPs:           req.ClientIPs,
		PathPrefix:          req.PathPrefix,
		PathExact:           req.PathExact,
		ExcludePaths:        req.ExcludePaths,
		MinLatencyMS:        req.MinLatencyMS,
		MaxLatencyMS:        req.MaxLatencyMS,
		Search:              req.Search,
		ExcludeStatic:       req.ExcludeStatic,
		ExcludeInternalPoll: req.ExcludeInternalPoll,
		Filters:             req.Filters,
	}

	// Pre-validate filter compilation so invalid fields/operators fail fast with 400.
	if _, err := vlogs.BuildFilterExpr(spec); err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid_filter", err.Error())
		return LogQueryRequest{}, vlogs.QuerySpec{}, false
	}

	return req, spec, true
}

func (h *Handler) handleQueryError(w http.ResponseWriter, op string, err error) {
	if errors.Is(err, context.DeadlineExceeded) {
		h.logger.Warn("victorialogs query timeout", "operation", op, "error", err)
		writeJSONError(w, http.StatusGatewayTimeout, "query_timeout", "log query timed out; try narrowing the time range or filters")
		return
	}
	if ue, ok := vlogs.IsUpstreamError(err); ok {
		h.logger.Error("victorialogs query failed", "operation", op, "upstream_status", ue.StatusCode, "error", ue)
		if ue.StatusCode >= 400 && ue.StatusCode < 500 {
			writeJSONError(w, http.StatusBadRequest, "upstream_rejected", "query rejected by log engine")
			return
		}
		writeJSONError(w, http.StatusBadGateway, "upstream_error", "log storage backend unavailable")
		return
	}
	h.logger.Warn("query validation error", "operation", op, "error", err)
	writeJSONError(w, http.StatusBadRequest, "invalid_query", err.Error())
}

func parseFromQueryParams(r *http.Request) (LogQueryRequest, error) {
	q := r.URL.Query()
	req := LogQueryRequest{
		Start:         q.Get("start"),
		End:           q.Get("end"),
		HostIDs:       multiParam(q, "host_id", "host_ids"),
		SourceTypes:   multiParam(q, "source_type", "source_types"),
		Hosts:         multiParam(q, "host", "hosts"),
		Methods:       multiParam(q, "method", "methods"),
		StatusClasses: multiParam(q, "status_class", "status_classes"),
		Levels:        multiParam(q, "level", "levels"),
		ClientIPs:     multiParam(q, "client_ip", "client_ips"),
		PathPrefix:    q.Get("path_prefix"),
		PathExact:     q.Get("path_exact"),
		ExcludePaths:  multiParam(q, "exclude_path", "exclude_paths"),
		Search:        q.Get("search"),
		Sort:          q.Get("sort"),
		Step:          q.Get("step"),
		GroupBy:       q.Get("group_by"),
		Fields:        multiParam(q, "field", "fields"),
	}

	for _, raw := range multiParam(q, "status", "statuses") {
		v, err := strconv.Atoi(raw)
		if err != nil {
			return LogQueryRequest{}, fmt.Errorf("invalid status %q", raw)
		}
		req.Statuses = append(req.Statuses, v)
	}
	if v := strings.TrimSpace(q.Get("min_latency_ms")); v != "" {
		f, err := strconv.ParseFloat(v, 64)
		if err != nil {
			return LogQueryRequest{}, fmt.Errorf("invalid min_latency_ms %q", v)
		}
		req.MinLatencyMS = &f
	}
	if v := strings.TrimSpace(q.Get("max_latency_ms")); v != "" {
		f, err := strconv.ParseFloat(v, 64)
		if err != nil {
			return LogQueryRequest{}, fmt.Errorf("invalid max_latency_ms %q", v)
		}
		req.MaxLatencyMS = &f
	}
	if v := strings.TrimSpace(q.Get("exclude_static")); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			return LogQueryRequest{}, fmt.Errorf("invalid exclude_static %q", v)
		}
		req.ExcludeStatic = b
	}
	if v := strings.TrimSpace(q.Get("exclude_internal_poll")); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			return LogQueryRequest{}, fmt.Errorf("invalid exclude_internal_poll %q", v)
		}
		req.ExcludeInternalPoll = b
	}
	if v := strings.TrimSpace(q.Get("limit")); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil {
			return LogQueryRequest{}, fmt.Errorf("invalid limit %q", v)
		}
		req.Limit = n
	}
	if v := strings.TrimSpace(q.Get("offset")); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil {
			return LogQueryRequest{}, fmt.Errorf("invalid offset %q", v)
		}
		req.Offset = n
	}
	if v := strings.TrimSpace(q.Get("fields_limit")); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil {
			return LogQueryRequest{}, fmt.Errorf("invalid fields_limit %q", v)
		}
		req.FieldsLimit = n
	}
	if v := strings.TrimSpace(q.Get("facet_limit")); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil {
			return LogQueryRequest{}, fmt.Errorf("invalid facet_limit %q", v)
		}
		req.FacetLimit = n
	}
	return req, nil
}

func multiParam(q map[string][]string, keys ...string) []string {
	var out []string
	for _, k := range keys {
		for _, raw := range q[k] {
			for _, part := range strings.Split(raw, ",") {
				if p := strings.TrimSpace(part); p != "" {
					out = append(out, p)
				}
			}
		}
	}
	return out
}

func elapsedMS(started time.Time) float64 {
	return math.Round(float64(time.Since(started).Microseconds())/10.0) / 100.0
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
