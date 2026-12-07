package server

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/http"
	"runtime/debug"
	"strings"
	"time"

	"github.com/lly-1122/kubesight/services/kubesight-core/internal/ingest"
	"github.com/lly-1122/kubesight/services/kubesight-core/internal/query"
)

// HealthChecker probes downstream VictoriaLogs readiness for /readyz.
type HealthChecker interface {
	HealthCheck(ctx context.Context) error
}

// Dependencies bundles the HTTP handlers and probes mounted by Server.
type Dependencies struct {
	IngestHandler *ingest.Handler
	QueryHandler  *query.Handler
	HealthChecker HealthChecker
	Logger        *slog.Logger
	Version       string
}

// NewHandler wires all Phase 1 routes and security/observability middlewares.
func NewHandler(deps Dependencies) http.Handler {
	logger := deps.Logger
	if logger == nil {
		logger = slog.Default()
	}
	version := strings.TrimSpace(deps.Version)
	if version == "" {
		version = "dev"
	}

	mux := http.NewServeMux()

	// Health & Readiness probes (no auth required; ClusterIP internal only).
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": map[string]string{"code": "method_not_allowed", "message": "GET or HEAD only"}})
			return
		}
		if r.Method == http.MethodHead {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"status":  "ok",
			"service": "kubesight-core",
			"version": version,
		})
	})

	mux.HandleFunc("/readyz", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": map[string]string{"code": "method_not_allowed", "message": "GET or HEAD only"}})
			return
		}
		if deps.HealthChecker != nil {
			ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
			defer cancel()
			if err := deps.HealthChecker.HealthCheck(ctx); err != nil {
				logger.Warn("readiness check failed", "error", err)
				if r.Method == http.MethodHead {
					w.Header().Set("Content-Type", "application/json; charset=utf-8")
					w.WriteHeader(http.StatusServiceUnavailable)
					return
				}
				writeJSON(w, http.StatusServiceUnavailable, map[string]any{
					"status":       "not_ready",
					"victorialogs": "unreachable",
				})
				return
			}
		}
		if r.Method == http.MethodHead {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"status":       "ready",
			"service":      "kubesight-core",
			"victorialogs": "ok",
		})
	})

	// Ingest Plane (authenticated by Go-side Bearer/X-Ingest-Token + dual rate limiting).
	if deps.IngestHandler != nil {
		mux.Handle("/ingest/v1/logs", deps.IngestHandler)
	}

	// Query BFF Plane (protected upstream by KubeSight Nginx `auth_request /_auth_verify`).
	if deps.QueryHandler != nil {
		mux.HandleFunc("/api/v1/logs/query", deps.QueryHandler.HandleQuery)
		mux.HandleFunc("/api/v1/logs/hits", deps.QueryHandler.HandleHits)
		mux.HandleFunc("/api/v1/logs/facets", deps.QueryHandler.HandleFacets)
		mux.HandleFunc("/api/v1/logs/summary", deps.QueryHandler.HandleSummary)
		mux.HandleFunc("/api/v1/logs/schema", deps.QueryHandler.HandleSchema)
	}

	// Structured 404 fallback.
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusNotFound, map[string]any{
			"error": map[string]string{
				"code":    "not_found",
				"message": "route not found",
			},
		})
	})

	return withMiddlewares(mux, logger)
}

func withMiddlewares(next http.Handler, logger *slog.Logger) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started := time.Now()

		reqID := sanitizeRequestID(r.Header.Get("X-Request-Id"))
		if reqID == "" {
			reqID = generateRequestID()
		}

		// Defense-in-depth response headers.
		w.Header().Set("X-Request-Id", reqID)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")

		sw := &statusWriter{ResponseWriter: w, status: http.StatusOK}

		defer func() {
			if rec := recover(); rec != nil {
				logger.Error("panic recovered in http handler",
					"request_id", reqID,
					"method", r.Method,
					"path", r.URL.Path,
					"panic", rec,
					"stack", string(debug.Stack()),
				)
				if !sw.wroteHeader {
					writeJSON(sw, http.StatusInternalServerError, map[string]any{
						"error": map[string]string{
							"code":    "internal_error",
							"message": "internal server error",
						},
					})
				}
			}
			// Never log Authorization/X-Ingest-Token headers or raw query strings (which may hold sensitive params).
			if r.URL.Path != "/healthz" {
				logger.Info("http_request",
					"request_id", reqID,
					"method", r.Method,
					"path", r.URL.Path,
					"status", sw.status,
					"bytes", sw.bytes,
					"duration_ms", float64(time.Since(started).Microseconds())/1000.0,
				)
			}
		}()

		next.ServeHTTP(sw, r)
	})
}

type statusWriter struct {
	http.ResponseWriter
	status      int
	bytes       int
	wroteHeader bool
}

func (w *statusWriter) WriteHeader(code int) {
	if !w.wroteHeader {
		w.status = code
		w.wroteHeader = true
		w.ResponseWriter.WriteHeader(code)
	}
}

func (w *statusWriter) Write(b []byte) (int, error) {
	if !w.wroteHeader {
		w.WriteHeader(http.StatusOK)
	}
	n, err := w.ResponseWriter.Write(b)
	w.bytes += n
	return n, err
}

func (w *statusWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

func sanitizeRequestID(raw string) string {
	raw = strings.TrimSpace(raw)
	if len(raw) == 0 || len(raw) > 64 {
		return ""
	}
	for _, r := range raw {
		if !((r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == '.') {
			return ""
		}
	}
	return raw
}

func generateRequestID() string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "ks-req"
	}
	return hex.EncodeToString(b[:])
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(payload)
}
