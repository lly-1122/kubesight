package vlogs

import (
	"errors"
	"fmt"
	"math"
	"net"
	"net/netip"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	MaxValuesPerFilter = 64
	MaxExtraFilters    = 32
	MaxSearchTerms     = 12
	MaxHitsBuckets     = 500
	MinHitsStep        = 5 * time.Second
	MaxHitsStep        = 24 * time.Hour
)

var (
	attrFieldPattern = regexp.MustCompile(`^attrs\.[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$`)
	dayDurationRegex = regexp.MustCompile(`^(\d+)d$`)
)

// AllowedFilterFields defines top-level Canonical Schema v1 fields permitted in query filters.
var AllowedFilterFields = []string{
	"host_id",
	"source_type",
	"host",
	"method",
	"path",
	"query_string",
	"status",
	"status_class",
	"latency_ms",
	"client_ip",
	"level",
	"service",
	"country",
	"cache_status",
	"request_id",
	"protocol",
	"upstream_addr",
	"upstream_status",
	"user_agent",
	"referer",
	"is_static",
	"is_internal_poll",
	"message",
}

// AllowedFacetFields defines low/medium-cardinality fields permitted for Top-N facet sidebar queries.
var AllowedFacetFields = []string{
	"path",
	"host",
	"method",
	"status_class",
	"status",
	"client_ip",
	"host_id",
	"source_type",
	"level",
	"service",
	"country",
	"cache_status",
	"upstream_status",
}

// AllowedGroupByFields defines fields permitted for time-series grouping on /hits.
var AllowedGroupByFields = []string{
	"status_class",
	"status",
	"method",
	"host",
	"host_id",
	"source_type",
	"level",
	"service",
	"country",
	"cache_status",
}

var (
	allowedFilterSet  = toSet(AllowedFilterFields)
	allowedFacetSet   = toSet(AllowedFacetFields)
	allowedGroupBySet = toSet(AllowedGroupByFields)
)

// FieldFilter represents a structured, injection-safe predicate on an allowlisted log field.
type FieldFilter struct {
	Field  string   `json:"field"`
	Op     string   `json:"op"`
	Value  string   `json:"value,omitempty"`
	Values []string `json:"values,omitempty"`
}

// QuerySpec is the validated, structured filter specification compiled into safe LogsQL.
type QuerySpec struct {
	Start               time.Time
	End                 time.Time
	HostIDs             []string
	SourceTypes         []string
	Hosts               []string
	Methods             []string
	StatusClasses       []string
	Statuses            []int
	Levels              []string
	ClientIPs           []string
	PathPrefix          string
	PathExact           string
	ExcludePaths        []string
	MinLatencyMS        *float64
	MaxLatencyMS        *float64
	Search              string
	ExcludeStatic       bool
	ExcludeInternalPoll bool
	Filters             []FieldFilter
}

// IsAllowedFilterField validates whether field may be filtered via FieldFilter.
func IsAllowedFilterField(field string) bool {
	if _, ok := allowedFilterSet[field]; ok {
		return true
	}
	return attrFieldPattern.MatchString(field)
}

// IsAllowedFacetField validates whether field may be queried in /facets.
func IsAllowedFacetField(field string) bool {
	_, ok := allowedFacetSet[field]
	return ok
}

// IsAllowedGroupByField validates whether field may be used as group_by in /hits.
func IsAllowedGroupByField(field string) bool {
	if field == "" {
		return true
	}
	_, ok := allowedGroupBySet[field]
	return ok
}

// ParseTimeWindow resolves start/end inputs (relative durations like "1h"/"7d", "now",
// RFC3339 timestamps, or Unix epoch seconds/ms) and enforces maxRange.
func ParseTimeWindow(startRaw, endRaw string, now time.Time, maxRange time.Duration) (time.Time, time.Time, error) {
	if now.IsZero() {
		now = time.Now().UTC()
	} else {
		now = now.UTC()
	}

	var endTime time.Time
	var err error
	endRaw = strings.TrimSpace(endRaw)
	if endRaw == "" || strings.EqualFold(endRaw, "now") {
		endTime = now
	} else {
		endTime, err = parsePointInTime(endRaw, now)
		if err != nil {
			return time.Time{}, time.Time{}, fmt.Errorf("invalid end time %q: %w", endRaw, err)
		}
	}

	var startTime time.Time
	startRaw = strings.TrimSpace(startRaw)
	if startRaw == "" {
		startTime = endTime.Add(-1 * time.Hour)
	} else {
		startTime, err = parsePointInTime(startRaw, endTime)
		if err != nil {
			return time.Time{}, time.Time{}, fmt.Errorf("invalid start time %q: %w", startRaw, err)
		}
	}

	if !startTime.Before(endTime) {
		return time.Time{}, time.Time{}, errors.New("start time must be strictly before end time")
	}
	if maxRange > 0 && endTime.Sub(startTime) > maxRange {
		return time.Time{}, time.Time{}, fmt.Errorf("time range %v exceeds maximum allowed %v", endTime.Sub(startTime).Round(time.Second), maxRange)
	}
	return startTime.UTC(), endTime.UTC(), nil
}

// ResolveStep validates an optional user-supplied step duration or selects an optimal auto-step.
func ResolveStep(stepRaw string, start, end time.Time) (time.Duration, error) {
	span := end.Sub(start)
	if span <= 0 {
		return 0, errors.New("invalid time span for step calculation")
	}

	stepRaw = strings.TrimSpace(stepRaw)
	if stepRaw == "" {
		switch {
		case span <= 15*time.Minute:
			return 15 * time.Second, nil
		case span <= 1*time.Hour:
			return 1 * time.Minute, nil
		case span <= 6*time.Hour:
			return 5 * time.Minute, nil
		case span <= 24*time.Hour:
			return 15 * time.Minute, nil
		case span <= 7*24*time.Hour:
			return 2 * time.Hour, nil
		default:
			return 6 * time.Hour, nil
		}
	}

	d, err := parseDurationWithDays(stepRaw)
	if err != nil {
		return 0, fmt.Errorf("invalid step %q: %w", stepRaw, err)
	}
	if d < MinHitsStep || d > MaxHitsStep {
		return 0, fmt.Errorf("step %v must be between %v and %v", d, MinHitsStep, MaxHitsStep)
	}
	buckets := int(math.Ceil(span.Seconds() / d.Seconds()))
	if buckets > MaxHitsBuckets {
		return 0, fmt.Errorf("step %v produces %d buckets (max %d)", d, buckets, MaxHitsBuckets)
	}
	return d, nil
}

// BuildFilterExpr compiles a structured QuerySpec into an injection-safe LogsQL filter expression.
// All values are strictly escaped and quoted; no pipes or arbitrary LogsQL syntax can be injected.
func BuildFilterExpr(spec QuerySpec) (string, error) {
	clauses := make([]string, 0, 16)

	if err := appendMultiExact(&clauses, "host_id", spec.HostIDs, false); err != nil {
		return "", err
	}
	if err := appendMultiExact(&clauses, "source_type", normalizeLowerSlice(spec.SourceTypes), false); err != nil {
		return "", err
	}
	if err := appendMultiExact(&clauses, "host", normalizeHostFilterSlice(spec.Hosts), false); err != nil {
		return "", err
	}
	if err := appendMultiExact(&clauses, "method", normalizeUpperSlice(spec.Methods), false); err != nil {
		return "", err
	}
	if err := appendMultiExact(&clauses, "status_class", normalizeLowerSlice(spec.StatusClasses), false); err != nil {
		return "", err
	}
	if len(spec.Statuses) > 0 {
		if len(spec.Statuses) > MaxValuesPerFilter {
			return "", fmt.Errorf("too many statuses (max %d)", MaxValuesPerFilter)
		}
		strStatuses := make([]string, 0, len(spec.Statuses))
		for _, st := range spec.Statuses {
			if st < 100 || st > 999 {
				return "", fmt.Errorf("invalid HTTP status filter: %d", st)
			}
			strStatuses = append(strStatuses, strconv.Itoa(st))
		}
		if err := appendMultiExact(&clauses, "status", strStatuses, false); err != nil {
			return "", err
		}
	}
	if err := appendMultiExact(&clauses, "level", normalizeLowerSlice(spec.Levels), false); err != nil {
		return "", err
	}
	if err := appendMultiExact(&clauses, "client_ip", spec.ClientIPs, false); err != nil {
		return "", err
	}

	if p := stripControlChars(spec.PathExact); p != "" {
		clauses = append(clauses, fmt.Sprintf("path:=%s", quoteLogsQL(p)))
	}
	if p := stripControlChars(spec.PathPrefix); p != "" {
		clauses = append(clauses, fmt.Sprintf("path:=%s*", quoteLogsQL(p)))
	}
	if len(spec.ExcludePaths) > 0 {
		if err := appendMultiExact(&clauses, "path", spec.ExcludePaths, true); err != nil {
			return "", err
		}
	}

	if spec.MinLatencyMS != nil {
		if math.IsNaN(*spec.MinLatencyMS) || math.IsInf(*spec.MinLatencyMS, 0) || *spec.MinLatencyMS < 0 {
			return "", errors.New("min_latency_ms must be a non-negative finite number")
		}
		clauses = append(clauses, fmt.Sprintf("latency_ms:>=%s", strconv.FormatFloat(*spec.MinLatencyMS, 'f', -1, 64)))
	}
	if spec.MaxLatencyMS != nil {
		if math.IsNaN(*spec.MaxLatencyMS) || math.IsInf(*spec.MaxLatencyMS, 0) || *spec.MaxLatencyMS < 0 {
			return "", errors.New("max_latency_ms must be a non-negative finite number")
		}
		if spec.MinLatencyMS != nil && *spec.MaxLatencyMS < *spec.MinLatencyMS {
			return "", errors.New("max_latency_ms must be >= min_latency_ms")
		}
		clauses = append(clauses, fmt.Sprintf("latency_ms:<=%s", strconv.FormatFloat(*spec.MaxLatencyMS, 'f', -1, 64)))
	}

	if spec.ExcludeStatic {
		clauses = append(clauses, `-is_static:="true"`)
	}
	if spec.ExcludeInternalPoll {
		clauses = append(clauses, `-is_internal_poll:="true"`)
	}

	if len(spec.Filters) > MaxExtraFilters {
		return "", fmt.Errorf("too many custom filters (max %d)", MaxExtraFilters)
	}
	for i, f := range spec.Filters {
		clause, err := compileFieldFilter(f)
		if err != nil {
			return "", fmt.Errorf("filters[%d]: %w", i, err)
		}
		if clause != "" {
			clauses = append(clauses, clause)
		}
	}

	if s := strings.TrimSpace(spec.Search); s != "" {
		terms := strings.Fields(s)
		if len(terms) > MaxSearchTerms {
			return "", fmt.Errorf("search query has too many terms (max %d)", MaxSearchTerms)
		}
		for _, term := range terms {
			q := quoteLogsQL(term)
			if q != `""` {
				clauses = append(clauses, q)
			}
		}
	}

	if len(clauses) == 0 {
		return "*", nil
	}
	return strings.Join(clauses, " "), nil
}

func compileFieldFilter(f FieldFilter) (string, error) {
	field := strings.TrimSpace(f.Field)
	if !IsAllowedFilterField(field) {
		return "", fmt.Errorf("unsupported filter field %q", field)
	}
	vlField := mapToVictoriaLogsField(field)

	op := strings.ToLower(strings.TrimSpace(f.Op))
	if op == "" {
		op = "eq"
	}

	switch op {
	case "eq":
		val := stripControlChars(f.Value)
		if val == "" {
			return "", errors.New("eq filter requires non-empty value")
		}
		return fmt.Sprintf("%s:=%s", vlField, quoteLogsQL(val)), nil

	case "neq":
		val := stripControlChars(f.Value)
		if val == "" {
			return "", errors.New("neq filter requires non-empty value")
		}
		return fmt.Sprintf("-%s:=%s", vlField, quoteLogsQL(val)), nil

	case "prefix":
		val := stripControlChars(f.Value)
		if val == "" {
			return "", errors.New("prefix filter requires non-empty value")
		}
		return fmt.Sprintf("%s:=%s*", vlField, quoteLogsQL(val)), nil

	case "not_prefix":
		val := stripControlChars(f.Value)
		if val == "" {
			return "", errors.New("not_prefix filter requires non-empty value")
		}
		return fmt.Sprintf("-%s:=%s*", vlField, quoteLogsQL(val)), nil

	case "contains":
		val := stripControlChars(f.Value)
		if val == "" {
			return "", errors.New("contains filter requires non-empty value")
		}
		return fmt.Sprintf("%s:~%s", vlField, quoteLogsQL(regexp.QuoteMeta(val))), nil

	case "not_contains":
		val := stripControlChars(f.Value)
		if val == "" {
			return "", errors.New("not_contains filter requires non-empty value")
		}
		return fmt.Sprintf("-%s:~%s", vlField, quoteLogsQL(regexp.QuoteMeta(val))), nil

	case "in", "not_in":
		vals := cleanNonEmpty(f.Values)
		if len(vals) == 0 {
			if single := stripControlChars(f.Value); single != "" {
				vals = []string{single}
			}
		}
		if len(vals) == 0 {
			return "", fmt.Errorf("%s filter requires at least one value", op)
		}
		var tmp []string
		if err := appendMultiExact(&tmp, vlField, vals, op == "not_in"); err != nil {
			return "", err
		}
		if len(tmp) == 0 {
			return "", nil
		}
		return tmp[0], nil

	default:
		return "", fmt.Errorf("unsupported filter operator %q", f.Op)
	}
}

func mapToVictoriaLogsField(field string) string {
	if field == "message" {
		return "_msg"
	}
	return field
}

func appendMultiExact(dst *[]string, field string, rawValues []string, negate bool) error {
	vals := cleanNonEmpty(rawValues)
	if len(vals) == 0 {
		return nil
	}
	if len(vals) > MaxValuesPerFilter {
		return fmt.Errorf("field %q has too many filter values (max %d)", field, MaxValuesPerFilter)
	}
	if len(vals) == 1 {
		prefix := ""
		if negate {
			prefix = "-"
		}
		*dst = append(*dst, fmt.Sprintf("%s%s:=%s", prefix, field, quoteLogsQL(vals[0])))
		return nil
	}
	parts := make([]string, 0, len(vals))
	for _, v := range vals {
		parts = append(parts, fmt.Sprintf("%s:=%s", field, quoteLogsQL(v)))
	}
	expr := "(" + strings.Join(parts, " OR ") + ")"
	if negate {
		expr = "-" + expr
	}
	*dst = append(*dst, expr)
	return nil
}

// quoteLogsQL safely quotes an untrusted string literal for LogsQL.
// Control characters (\x00, \r, \n) are stripped; backslash and double-quote are escaped.
func quoteLogsQL(s string) string {
	var b strings.Builder
	b.Grow(len(s) + 2)
	b.WriteByte('"')
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			continue
		}
		if r == '\\' || r == '"' {
			b.WriteByte('\\')
		}
		b.WriteRune(r)
	}
	b.WriteByte('"')
	return b.String()
}

func parsePointInTime(raw string, ref time.Time) (time.Time, error) {
	if strings.EqualFold(raw, "now") {
		return ref.UTC(), nil
	}
	if d, err := parseDurationWithDays(raw); err == nil {
		if d <= 0 {
			return time.Time{}, errors.New("relative lookback duration must be positive")
		}
		return ref.Add(-d).UTC(), nil
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339} {
		if t, err := time.Parse(layout, raw); err == nil {
			return t.UTC(), nil
		}
	}
	if f, err := strconv.ParseFloat(raw, 64); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) && f > 0 {
		if f >= 1e11 {
			return time.UnixMilli(int64(f)).UTC(), nil
		}
		sec, frac := math.Modf(f)
		return time.Unix(int64(sec), int64(math.Round(frac*1e9))).UTC(), nil
	}
	return time.Time{}, errors.New("expected RFC3339 timestamp, unix epoch, or relative duration (e.g. 15m, 1h, 7d)")
}

func parseDurationWithDays(raw string) (time.Duration, error) {
	s := strings.TrimSpace(strings.ToLower(raw))
	if m := dayDurationRegex.FindStringSubmatch(s); len(m) == 2 {
		days, err := strconv.Atoi(m[1])
		if err != nil || days <= 0 || days > 3650 {
			return 0, fmt.Errorf("invalid day duration %q", raw)
		}
		return time.Duration(days) * 24 * time.Hour, nil
	}
	return time.ParseDuration(s)
}

func cleanNonEmpty(in []string) []string {
	if len(in) == 0 {
		return nil
	}
	out := make([]string, 0, len(in))
	for _, s := range in {
		s = stripControlChars(s)
		if s != "" && !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	return out
}

func stripControlChars(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			continue
		}
		b.WriteRune(r)
	}
	return strings.TrimSpace(b.String())
}

func normalizeHostFilterSlice(in []string) []string {
	if len(in) == 0 {
		return nil
	}
	out := make([]string, 0, len(in))
	for _, raw := range in {
		s := stripControlChars(raw)
		if s == "" {
			continue
		}
		if addr, err := netip.ParseAddr(s); err == nil {
			out = append(out, addr.Unmap().String())
			continue
		}
		if strings.HasPrefix(s, "[") && strings.HasSuffix(s, "]") {
			if addr, err := netip.ParseAddr(s[1 : len(s)-1]); err == nil {
				out = append(out, addr.Unmap().String())
				continue
			}
		}
		if h, port, err := net.SplitHostPort(s); err == nil && port != "" {
			if _, pErr := strconv.Atoi(port); pErr == nil {
				s = h
				if addr, aErr := netip.ParseAddr(s); aErr == nil {
					out = append(out, addr.Unmap().String())
					continue
				}
			}
		}
		s = strings.TrimSuffix(strings.ToLower(strings.TrimSpace(s)), ".")
		if s != "" {
			out = append(out, s)
		}
	}
	return out
}

func normalizeLowerSlice(in []string) []string {
	out := make([]string, 0, len(in))
	for _, s := range in {
		if s = strings.ToLower(strings.TrimSpace(s)); s != "" {
			out = append(out, s)
		}
	}
	return out
}

func normalizeUpperSlice(in []string) []string {
	out := make([]string, 0, len(in))
	for _, s := range in {
		if s = strings.ToUpper(strings.TrimSpace(s)); s != "" {
			out = append(out, s)
		}
	}
	return out
}

func toSet(items []string) map[string]struct{} {
	m := make(map[string]struct{}, len(items))
	for _, it := range items {
		m[it] = struct{}{}
	}
	return m
}
