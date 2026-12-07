package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"

	"github.com/lly-1122/kubesight/services/kubesight-core/internal/config"
	"github.com/lly-1122/kubesight/services/kubesight-core/internal/ingest"
	"github.com/lly-1122/kubesight/services/kubesight-core/internal/query"
	"github.com/lly-1122/kubesight/services/kubesight-core/internal/schema"
	"github.com/lly-1122/kubesight/services/kubesight-core/internal/security"
	"github.com/lly-1122/kubesight/services/kubesight-core/internal/server"
	"github.com/lly-1122/kubesight/services/kubesight-core/internal/vlogs"
)

var version = "0.1.0-phase1"

func main() {
	cfg, err := config.LoadFromEnv()
	if err != nil {
		slog.New(slog.NewJSONHandler(os.Stderr, nil)).Error("failed to load kubesight-core configuration", "error", err)
		os.Exit(1)
	}

	logger := newLogger(cfg.LogLevel)

	tokenAuth, err := security.NewTokenAuthenticator(cfg.Tokens)
	if err != nil {
		logger.Error("failed to initialize token authenticator", "error", err)
		os.Exit(1)
	}

	tokenLimiter := security.NewKeyedRateLimiter(
		cfg.IngestRateLimitRPS,
		cfg.IngestRateLimitBurst,
		cfg.RateLimitMaxKeys,
		cfg.RateLimitIdleTTL,
	)
	ipLimiter := security.NewKeyedRateLimiter(
		cfg.IngestIPRateLimitRPS,
		cfg.IngestIPRateBurst,
		cfg.RateLimitMaxKeys,
		cfg.RateLimitIdleTTL,
	)

	noiseClassifier := schema.NewNoiseClassifier(schema.NoiseConfig{
		ExtraStaticPrefixes: cfg.ExtraStaticPrefixes,
		ExtraPollPaths:      cfg.ExtraPollPaths,
		ExtraPollPrefixes:   cfg.ExtraPollPrefixes,
	})

	vlClient := vlogs.NewClient(cfg.VictoriaLogsURL, cfg.IngestUpstreamTime, cfg.QueryTimeout)

	ingestHandler := ingest.NewHandler(
		tokenAuth,
		tokenLimiter,
		ipLimiter,
		noiseClassifier,
		vlClient,
		logger,
		ingest.Options{
			MaxBodyBytes:      cfg.MaxIngestBodyBytes,
			MaxBatchEvents:    cfg.MaxIngestBatchEvents,
			TrustProxyHeaders: cfg.TrustProxyHeaders,
			UpstreamTimeout:   cfg.IngestUpstreamTime,
		},
	)

	queryHandler := query.NewHandler(
		vlClient,
		noiseClassifier,
		logger,
		query.Options{
			MaxLimit:     cfg.MaxQueryLimit,
			MaxRange:     cfg.MaxQueryRange,
			QueryTimeout: cfg.QueryTimeout,
		},
	)

	httpHandler := server.NewHandler(server.Dependencies{
		IngestHandler: ingestHandler,
		QueryHandler:  queryHandler,
		HealthChecker: vlClient,
		Logger:        logger,
		Version:       version,
	})

	srv := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           httpHandler,
		ReadHeaderTimeout: cfg.ReadHeaderTimeout,
		ReadTimeout:       cfg.ReadTimeout,
		WriteTimeout:      cfg.WriteTimeout,
		IdleTimeout:       cfg.IdleTimeout,
	}

	errCh := make(chan error, 1)
	go func() {
		logger.Info("kubesight-core listening",
			"addr", cfg.ListenAddr,
			"version", version,
			"tokens_loaded", len(cfg.Tokens),
			"victorialogs_url", cfg.VictoriaLogsURL,
		)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	sigCtx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	select {
	case err := <-errCh:
		if err != nil {
			logger.Error("http server terminated unexpectedly", "error", err)
			os.Exit(1)
		}
	case <-sigCtx.Done():
		logger.Info("shutdown signal received, draining connections")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), cfg.ShutdownGracePeriod)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			logger.Error("graceful shutdown failed", "error", err)
			os.Exit(1)
		}
		logger.Info("kubesight-core stopped cleanly")
	}
}

func newLogger(level string) *slog.Logger {
	var lvl slog.Level
	switch level {
	case "debug":
		lvl = slog.LevelDebug
	case "warn":
		lvl = slog.LevelWarn
	case "error":
		lvl = slog.LevelError
	default:
		lvl = slog.LevelInfo
	}
	return slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: lvl}))
}
