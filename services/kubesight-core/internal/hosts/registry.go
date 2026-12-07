// Package hosts reserves the Phase 2 multi-host registration and heartbeat domain contract.
//
// In Phase 1, host identity is bound statically to ingest tokens in internal/config and
// internal/security. In Phase 2, implementations of Registry will back external host
// enrollment, agent heartbeat tracking, and dynamic token lifecycle management without
// changing the ingest or query pipeline contracts.
package hosts

import (
	"context"
	"time"
)

// HostStatus represents the liveness state of a managed host or edge agent.
type HostStatus string

const (
	HostStatusOnline   HostStatus = "online"
	HostStatusDegraded HostStatus = "degraded"
	HostStatusOffline  HostStatus = "offline"
)

// HostRecord describes a registered host or log-shipping agent.
type HostRecord struct {
	HostID        string            `json:"host_id"`
	DisplayName   string            `json:"display_name"`
	Environment   string            `json:"environment,omitempty"`
	Region        string            `json:"region,omitempty"`
	AgentVersion  string            `json:"agent_version,omitempty"`
	SourceTypes   []string          `json:"source_types,omitempty"`
	Labels        map[string]string `json:"labels,omitempty"`
	Status        HostStatus        `json:"status"`
	LastHeartbeat time.Time         `json:"last_heartbeat"`
	RegisteredAt  time.Time         `json:"registered_at"`
}

// HeartbeatPayload is sent periodically by Phase 2 managed agents.
type HeartbeatPayload struct {
	HostID        string            `json:"host_id"`
	AgentVersion  string            `json:"agent_version"`
	UptimeSeconds int64             `json:"uptime_seconds"`
	ActiveSources []string          `json:"active_sources,omitempty"`
	Metadata      map[string]string `json:"metadata,omitempty"`
}

// Registry defines the Phase 2 contract for host registration and heartbeat persistence.
type Registry interface {
	Upsert(ctx context.Context, host HostRecord) error
	RecordHeartbeat(ctx context.Context, hb HeartbeatPayload, at time.Time) error
	Get(ctx context.Context, hostID string) (HostRecord, bool, error)
	List(ctx context.Context) ([]HostRecord, error)
}
