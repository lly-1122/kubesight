package security

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/lly-1122/kubesight/services/kubesight-core/internal/config"
)

var (
	ErrMissingToken        = errors.New("missing ingest token")
	ErrInvalidToken        = errors.New("invalid ingest token")
	ErrSourceTypeForbidden = errors.New("source_type not allowed for this ingest token")
)

// Principal represents an authenticated ingest caller resolved from an ingest token.
// It never contains raw token secrets.
type Principal struct {
	TokenID           string
	HostID            string
	DefaultSourceType string
	allowedSources    map[string]struct{}
	RateLimitRPS      float64
	RateLimitBurst    int
}

// ResolveSourceType enforces the token's source_type policy:
//   - Empty requested value is forcibly filled with DefaultSourceType.
//   - Non-empty requested value must be in AllowedSourceTypes (or equal to DefaultSourceType
//     when AllowedSourceTypes is omitted); otherwise ErrSourceTypeForbidden is returned.
func (p Principal) ResolveSourceType(requested string) (string, error) {
	req := strings.ToLower(strings.TrimSpace(requested))
	if req == "" {
		return p.DefaultSourceType, nil
	}
	if _, ok := p.allowedSources[req]; ok {
		return req, nil
	}
	return "", fmt.Errorf("%w: %q", ErrSourceTypeForbidden, req)
}

type tokenEntry struct {
	digest    [32]byte
	principal Principal
}

// TokenAuthenticator verifies ingest tokens in constant time using SHA-256 digests.
type TokenAuthenticator struct {
	entries []tokenEntry
}

// NewTokenAuthenticator compiles configured TokenSpecs into a constant-time authenticator.
func NewTokenAuthenticator(specs []config.TokenSpec) (*TokenAuthenticator, error) {
	if len(specs) == 0 {
		return nil, errors.New("token authenticator requires at least one token spec")
	}
	entries := make([]tokenEntry, 0, len(specs))
	for _, s := range specs {
		var digest [32]byte
		switch {
		case s.Token != "":
			digest = sha256.Sum256([]byte(s.Token))
		case s.TokenSHA256 != "":
			b, err := hex.DecodeString(strings.ToLower(strings.TrimSpace(s.TokenSHA256)))
			if err != nil || len(b) != 32 {
				return nil, fmt.Errorf("invalid token_sha256 for token id %q", s.ID)
			}
			copy(digest[:], b)
		default:
			return nil, fmt.Errorf("token id %q has neither token nor token_sha256", s.ID)
		}

		allowed := make(map[string]struct{}, max(1, len(s.AllowedSourceTypes)))
		allowed[s.DefaultSourceType] = struct{}{}
		for _, st := range s.AllowedSourceTypes {
			st = strings.ToLower(strings.TrimSpace(st))
			if st != "" {
				allowed[st] = struct{}{}
			}
		}

		entries = append(entries, tokenEntry{
			digest: digest,
			principal: Principal{
				TokenID:           s.ID,
				HostID:            s.HostID,
				DefaultSourceType: s.DefaultSourceType,
				allowedSources:    allowed,
				RateLimitRPS:      s.RateLimitRPS,
				RateLimitBurst:    s.RateLimitBurst,
			},
		})
	}
	return &TokenAuthenticator{entries: entries}, nil
}

// AuthenticateRequest extracts the ingest token from Authorization: Bearer or X-Ingest-Token
// headers (never query params) and validates it in constant time.
func (a *TokenAuthenticator) AuthenticateRequest(r *http.Request) (Principal, error) {
	if a == nil || len(a.entries) == 0 {
		return Principal{}, ErrInvalidToken
	}

	rawToken := extractIngestToken(r)
	if rawToken == "" {
		return Principal{}, ErrMissingToken
	}

	gotDigest := sha256.Sum256([]byte(rawToken))

	// Scan all entries to avoid early-exit timing signals.
	matchedIdx := -1
	for i := range a.entries {
		if subtle.ConstantTimeCompare(gotDigest[:], a.entries[i].digest[:]) == 1 {
			matchedIdx = i
		}
	}
	if matchedIdx < 0 {
		return Principal{}, ErrInvalidToken
	}
	return a.entries[matchedIdx].principal, nil
}

func extractIngestToken(r *http.Request) string {
	authz := strings.TrimSpace(r.Header.Get("Authorization"))
	if authz != "" {
		// Case-insensitive "Bearer " prefix per RFC 6750 / RFC 7235.
		if len(authz) > 7 && strings.EqualFold(authz[:7], "bearer ") {
			if tok := strings.TrimSpace(authz[7:]); tok != "" {
				return tok
			}
		}
	}
	if tok := strings.TrimSpace(r.Header.Get("X-Ingest-Token")); tok != "" {
		return tok
	}
	return ""
}
