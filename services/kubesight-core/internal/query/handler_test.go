package query

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/lly-1122/kubesight/services/kubesight-core/internal/schema"
	"github.com/lly-1122/kubesight/services/kubesight-core/internal/vlogs"
)

type fakeReader struct {
	mu           sync.Mutex
	lastSpec     vlogs.QuerySpec
	err          error
	summaryCalls atomic.Int64
	countCalls   atomic.Int64
}

func (f *fakeReader) setLastSpec(spec vlogs.QuerySpec) {
	f.mu.Lock()
	f.lastSpec = spec
	f.mu.Unlock()
}

func (f *fakeReader) getLastSpec() vlogs.QuerySpec {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.lastSpec
}

func (f *fakeReader) QueryLogs(_ context.Context, spec vlogs.QuerySpec, limit, offset int, sortAsc bool) (vlogs.QueryResult, error) {
	f.setLastSpec(spec)
	if f.err != nil {
		return vlogs.QueryResult{}, f.err
	}
	return vlogs.QueryResult{
		Items: []schema.LogEvent{{
			Timestamp:   "2026-12-07T08:00:00Z",
			HostID:      "k3s-master-01",
			SourceType:  "nginx_access",
			Method:      "GET",
			Path:        "/api/agents",
			Status:      200,
			StatusClass: "2xx",
			LatencyMS:   12.5,
		}},
		HasMore:       false,
		CompiledQuery: `* | sort by (_time desc)`,
	}, nil
}

func (f *fakeReader) QueryHits(_ context.Context, spec vlogs.QuerySpec, step time.Duration, groupBy string, fieldsLimit int) (vlogs.HitsResult, error) {
	f.setLastSpec(spec)
	if f.err != nil {
		return vlogs.HitsResult{}, f.err
	}
	return vlogs.HitsResult{
		Step:    step.String(),
		GroupBy: groupBy,
		Total:   100,
		Series: []vlogs.HitsSeries{{
			Key:        "2xx",
			Fields:     map[string]string{"status_class": "2xx"},
			Timestamps: []string{"2026-12-07T07:00:00Z"},
			Values:     []uint64{100},
			Total:      100,
		}},
		CompiledQuery: `*`,
	}, nil
}

func (f *fakeReader) QueryFieldValues(_ context.Context, spec vlogs.QuerySpec, field string, limit int) ([]vlogs.FacetValue, error) {
	f.setLastSpec(spec)
	if f.err != nil {
		return nil, f.err
	}
	if field == "path" {
		return []vlogs.FacetValue{
			{Value: "/api/agents", Hits: 41},
			{Value: "/api/sessions", Hits: 9},
		}, nil
	}
	return []vlogs.FacetValue{{Value: "2xx", Hits: 90}}, nil
}

func (f *fakeReader) QuerySummary(_ context.Context, spec vlogs.QuerySpec) (vlogs.SummaryResult, error) {
	f.summaryCalls.Add(1)
	f.setLastSpec(spec)
	if f.err != nil {
		return vlogs.SummaryResult{}, f.err
	}
	return vlogs.SummaryResult{
		Total:        100,
		OK2xx:        90,
		Err4xx:       8,
		Err5xx:       2,
		ErrorRatePct: 10,
		P95LatencyMS: 42.5,
		UniqueIPs:    12,
		UniquePaths:  18,
	}, nil
}

func (f *fakeReader) QueryCount(_ context.Context, spec vlogs.QuerySpec) (uint64, error) {
	f.countCalls.Add(1)
	f.setLastSpec(spec)
	if f.err != nil {
		return 0, f.err
	}
	return 100, nil
}

func TestQueryEndpointsAndPercentages(t *testing.T) {
	reader := &fakeReader{}
	h := NewHandler(reader, schema.NewNoiseClassifier(schema.NoiseConfig{}), nil, Options{
		MaxLimit:     500,
		MaxRange:     30 * 24 * time.Hour,
		QueryTimeout: 5 * time.Second,
	}).WithClock(func() time.Time { return time.Date(2026, 12, 7, 8, 0, 0, 0, time.UTC) })

	// 1. POST /api/v1/logs/query with noise exclusion flags
	req := httptest.NewRequest(http.MethodPost, "/api/v1/logs/query", strings.NewReader(`{
		"start":"1h",
		"end":"now",
		"exclude_static":true,
		"exclude_internal_poll":true,
		"status_classes":["2xx","5xx"],
		"limit":50
	}`))
	rec := httptest.NewRecorder()
	h.HandleQuery(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("HandleQuery expected 200, got %d body=%s", rec.Code, rec.Body.String())
	}
	if !reader.getLastSpec().ExcludeStatic || !reader.getLastSpec().ExcludeInternalPoll {
		t.Fatalf("noise exclusion flags not propagated: %+v", reader.getLastSpec())
	}

	// 2. POST /api/v1/logs/facets verifies exact percentage against total_hits=100
	//    and verifies lightweight QueryCount was used instead of heavy QuerySummary.
	reqF := httptest.NewRequest(http.MethodPost, "/api/v1/logs/facets", strings.NewReader(`{
		"start":"1h",
		"fields":["path","status_class"],
		"facet_limit":10
	}`))
	recF := httptest.NewRecorder()
	h.HandleFacets(recF, reqF)
	if recF.Code != http.StatusOK {
		t.Fatalf("HandleFacets expected 200, got %d body=%s", recF.Code, recF.Body.String())
	}
	if reader.countCalls.Load() != 1 || reader.summaryCalls.Load() != 0 {
		t.Fatalf("HandleFacets must call QueryCount (got %d) and NOT QuerySummary (got %d)", reader.countCalls.Load(), reader.summaryCalls.Load())
	}
	var fResp struct {
		TotalHits uint64       `json:"total_hits"`
		Facets    []FacetGroup `json:"facets"`
	}
	if err := json.Unmarshal(recF.Body.Bytes(), &fResp); err != nil {
		t.Fatalf("decode facets response: %v", err)
	}
	if fResp.TotalHits != 100 || len(fResp.Facets) != 2 || fResp.Facets[0].Values[0].Pct != 41 {
		t.Fatalf("unexpected facet percentage calculation: %+v", fResp)
	}

	// 3. GET /api/v1/logs/schema (verifying aligned default_noise_rules key)
	reqS := httptest.NewRequest(http.MethodGet, "/api/v1/logs/schema", nil)
	recS := httptest.NewRecorder()
	h.HandleSchema(recS, reqS)
	if recS.Code != http.StatusOK || !strings.Contains(recS.Body.String(), `"schema_version":"v1"`) || !strings.Contains(recS.Body.String(), `"default_noise_rules"`) {
		t.Fatalf("HandleSchema unexpected response: %d %s", recS.Code, recS.Body.String())
	}
}

func TestQueryValidationAndErrorMapping(t *testing.T) {
	reader := &fakeReader{}
	h := NewHandler(reader, nil, nil, Options{MaxLimit: 100, MaxRange: 24 * time.Hour, QueryTimeout: 5 * time.Second})

	// Unknown JSON field must fail loudly with 400.
	req := httptest.NewRequest(http.MethodPost, "/api/v1/logs/query", strings.NewReader(`{"raw_logsql":"* | delete"}`))
	rec := httptest.NewRecorder()
	h.HandleQuery(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("unknown JSON field should return 400, got %d", rec.Code)
	}

	// Trailing JSON garbage must fail with 400.
	reqTrail := httptest.NewRequest(http.MethodPost, "/api/v1/logs/query", strings.NewReader(`{"start":"1h"}{"extra":1}`))
	recTrail := httptest.NewRecorder()
	h.HandleQuery(recTrail, reqTrail)
	if recTrail.Code != http.StatusBadRequest {
		t.Fatalf("trailing JSON should return 400, got %d body=%s", recTrail.Code, recTrail.Body.String())
	}

	// Excessive offset must fail with 400.
	reqOff := httptest.NewRequest(http.MethodPost, "/api/v1/logs/query", strings.NewReader(`{"start":"1h","offset":999999}`))
	recOff := httptest.NewRecorder()
	h.HandleQuery(recOff, reqOff)
	if recOff.Code != http.StatusBadRequest {
		t.Fatalf("excessive offset should return 400, got %d", recOff.Code)
	}

	// Disallowed facet field must fail with 400.
	req2 := httptest.NewRequest(http.MethodGet, "/api/v1/logs/facets?fields=user_agent", nil)
	rec2 := httptest.NewRecorder()
	h.HandleFacets(rec2, req2)
	if rec2.Code != http.StatusBadRequest {
		t.Fatalf("disallowed facet field should return 400, got %d", rec2.Code)
	}

	// Timeout error maps to 504 Gateway Timeout.
	reader.err = context.DeadlineExceeded
	req3 := httptest.NewRequest(http.MethodGet, "/api/v1/logs/summary?start=1h", nil)
	rec3 := httptest.NewRecorder()
	h.HandleSummary(rec3, req3)
	if rec3.Code != http.StatusGatewayTimeout {
		t.Fatalf("timeout should map to 504, got %d", rec3.Code)
	}
}

func TestHandleFacetsConcurrencyAndErrorCancellation(t *testing.T) {
	reader := &fakeReader{}
	h := NewHandler(reader, nil, nil, Options{MaxLimit: 100, MaxRange: 24 * time.Hour, QueryTimeout: 5 * time.Second})

	var wg sync.WaitGroup
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			req := httptest.NewRequest(http.MethodPost, "/api/v1/logs/facets", strings.NewReader(`{"start":"1h"}`))
			rec := httptest.NewRecorder()
			h.HandleFacets(rec, req)
			if rec.Code != http.StatusOK {
				t.Errorf("concurrent HandleFacets expected 200, got %d", rec.Code)
			}
		}()
	}
	wg.Wait()

	// Verify percentage denominator is totalHits (summary total = 100), NOT Top-N sum (41 + 9 = 50).
	recPct := httptest.NewRecorder()
	h.HandleFacets(recPct, httptest.NewRequest(http.MethodPost, "/api/v1/logs/facets", strings.NewReader(`{"start":"1h","fields":["path"]}`)))
	if recPct.Code != http.StatusOK {
		t.Fatalf("HandleFacets expected 200, got %d body=%s", recPct.Code, recPct.Body.String())
	}
	var facetResp struct {
		TotalHits uint64       `json:"total_hits"`
		Facets    []FacetGroup `json:"facets"`
	}
	if err := json.Unmarshal(recPct.Body.Bytes(), &facetResp); err != nil {
		t.Fatalf("decode HandleFacets response: %v", err)
	}
	if facetResp.TotalHits != 100 || len(facetResp.Facets) != 1 || len(facetResp.Facets[0].Values) != 2 {
		t.Fatalf("unexpected facets payload: %+v", facetResp)
	}
	if facetResp.Facets[0].Values[0].Pct != 41 || facetResp.Facets[0].Values[1].Pct != 9 {
		t.Fatalf("expected pct against totalHits=100 (41%%, 9%%), got %.2f%%, %.2f%%",
			facetResp.Facets[0].Values[0].Pct, facetResp.Facets[0].Values[1].Pct)
	}

	// Verify sibling error cancellation returns cleanly without hanging or panicking.
	errReader := &fakeReader{err: &vlogs.UpstreamError{StatusCode: 500, Operation: "field_values", Message: "boom"}}
	hErr := NewHandler(errReader, nil, nil, Options{MaxLimit: 100, MaxRange: 24 * time.Hour, QueryTimeout: 5 * time.Second})
	rec := httptest.NewRecorder()
	hErr.HandleFacets(rec, httptest.NewRequest(http.MethodPost, "/api/v1/logs/facets", strings.NewReader(`{"start":"1h"}`)))
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("expected 502 on upstream facet error, got %d body=%s", rec.Code, rec.Body.String())
	}
}
