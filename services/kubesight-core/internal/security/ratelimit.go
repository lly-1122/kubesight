package security

import (
	"container/list"
	"math"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"
)

const maxXFFHops = 16

// RateLimitDecision describes the outcome of a rate limit check.
type RateLimitDecision struct {
	Allowed    bool
	Remaining  int
	Limit      int
	RetryAfter time.Duration
}

type tokenBucket struct {
	key      string
	tokens   float64
	lastTick time.Time
	lastSeen time.Time
	rps      float64
	burst    float64
}

// KeyedRateLimiter is a concurrency-safe, memory-bounded token-bucket rate limiter
// backed by an O(1) LRU list to prevent CPU amplification under randomized-IP floods.
type KeyedRateLimiter struct {
	mu           sync.Mutex
	defaultRPS   float64
	defaultBurst int
	maxKeys      int
	idleTTL      time.Duration
	nowFn        func() time.Time
	buckets      map[string]*list.Element
	order        *list.List // front = most recently seen, back = least recently seen
	lastSweep    time.Time
}

// NewKeyedRateLimiter creates a bounded token-bucket limiter.
func NewKeyedRateLimiter(defaultRPS float64, defaultBurst int, maxKeys int, idleTTL time.Duration) *KeyedRateLimiter {
	if defaultRPS <= 0 || math.IsNaN(defaultRPS) || math.IsInf(defaultRPS, 0) {
		defaultRPS = 50
	}
	if defaultBurst < 1 {
		defaultBurst = 1
	}
	if maxKeys < 16 {
		maxKeys = 1024
	}
	if idleTTL <= 0 {
		idleTTL = 10 * time.Minute
	}
	now := time.Now
	return &KeyedRateLimiter{
		defaultRPS:   defaultRPS,
		defaultBurst: defaultBurst,
		maxKeys:      maxKeys,
		idleTTL:      idleTTL,
		nowFn:        now,
		buckets:      make(map[string]*list.Element),
		order:        list.New(),
		lastSweep:    now(),
	}
}

// WithClock overrides the clock (used in deterministic unit tests).
func (l *KeyedRateLimiter) WithClock(fn func() time.Time) *KeyedRateLimiter {
	l.mu.Lock()
	defer l.mu.Unlock()
	if fn != nil {
		l.nowFn = fn
		l.lastSweep = fn()
	}
	return l
}

// Allow checks and consumes 1 token for key using the limiter's default rate/burst.
func (l *KeyedRateLimiter) Allow(key string) RateLimitDecision {
	return l.AllowWithLimit(key, l.defaultRPS, l.defaultBurst)
}

// AllowWithLimit checks and consumes 1 token for key using custom rps/burst when > 0.
func (l *KeyedRateLimiter) AllowWithLimit(key string, rps float64, burst int) RateLimitDecision {
	if rps <= 0 || math.IsNaN(rps) || math.IsInf(rps, 0) {
		rps = l.defaultRPS
	}
	if burst < 1 {
		burst = l.defaultBurst
	}
	burstF := float64(burst)

	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.nowFn()
	if now.Sub(l.lastSweep) >= l.idleTTL/2 {
		l.sweepIdleLocked(now)
	}

	var b *tokenBucket
	if elem, exists := l.buckets[key]; !exists {
		if len(l.buckets) >= l.maxKeys {
			l.sweepIdleLocked(now)
			if len(l.buckets) >= l.maxKeys {
				l.evictOldestLocked()
			}
		}
		b = &tokenBucket{
			key:      key,
			tokens:   burstF,
			lastTick: now,
			lastSeen: now,
			rps:      rps,
			burst:    burstF,
		}
		elem = l.order.PushFront(b)
		l.buckets[key] = elem
	} else {
		b = elem.Value.(*tokenBucket)
		// Refill tokens based on elapsed time.
		elapsed := now.Sub(b.lastTick).Seconds()
		if elapsed > 0 {
			b.tokens = math.Min(burstF, b.tokens+elapsed*rps)
			b.lastTick = now
		}
		if b.tokens > burstF {
			b.tokens = burstF
		}
		b.rps = rps
		b.burst = burstF
		b.lastSeen = now
		l.order.MoveToFront(elem)
	}

	if b.tokens >= 1.0 {
		b.tokens -= 1.0
		return RateLimitDecision{
			Allowed:   true,
			Remaining: int(math.Floor(b.tokens)),
			Limit:     burst,
		}
	}

	deficit := 1.0 - b.tokens
	retrySec := deficit / rps
	retryAfter := time.Duration(math.Ceil(retrySec*1000)) * time.Millisecond
	if retryAfter < 100*time.Millisecond {
		retryAfter = 100 * time.Millisecond
	}
	return RateLimitDecision{
		Allowed:    false,
		Remaining:  0,
		Limit:      burst,
		RetryAfter: retryAfter,
	}
}

// Len returns the current number of tracked buckets (useful for tests/metrics).
func (l *KeyedRateLimiter) Len() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.buckets)
}

func (l *KeyedRateLimiter) sweepIdleLocked(now time.Time) {
	l.lastSweep = now
	// Order list is maintained in MRU->LRU order, so expired entries live strictly at the tail.
	for elem := l.order.Back(); elem != nil; {
		b := elem.Value.(*tokenBucket)
		if now.Sub(b.lastSeen) <= l.idleTTL {
			break
		}
		prev := elem.Prev()
		l.order.Remove(elem)
		delete(l.buckets, b.key)
		elem = prev
	}
}

func (l *KeyedRateLimiter) evictOldestLocked() {
	if elem := l.order.Back(); elem != nil {
		b := elem.Value.(*tokenBucket)
		l.order.Remove(elem)
		delete(l.buckets, b.key)
	}
}

// ExtractClientIP resolves the caller's IP address for IP-dimension rate limiting and logging.
// When trustProxy is true, header precedence is:
// CF-Connecting-IP -> X-Real-IP -> X-Forwarded-For -> RemoteAddr.
func ExtractClientIP(r *http.Request, trustProxy bool) string {
	if r == nil {
		return "unknown"
	}
	if trustProxy {
		if cfIP := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); cfIP != "" {
			if ip := parseIPString(cfIP); ip != "" {
				return ip
			}
		}
		if xri := strings.TrimSpace(r.Header.Get("X-Real-IP")); xri != "" {
			if ip := parseIPString(xri); ip != "" {
				return ip
			}
		}
		seenHops := 0
		for _, hdr := range r.Header.Values("X-Forwarded-For") {
			if seenHops >= maxXFFHops {
				break
			}
			for _, hop := range strings.Split(hdr, ",") {
				if seenHops >= maxXFFHops {
					break
				}
				seenHops++
				if ip := parseIPString(hop); ip != "" {
					return ip
				}
			}
		}
	}
	if ip := parseIPString(r.RemoteAddr); ip != "" {
		return ip
	}
	return "unknown"
}

func parseIPString(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	if strings.HasPrefix(raw, "[") && strings.HasSuffix(raw, "]") {
		if addr, err := netip.ParseAddr(raw[1 : len(raw)-1]); err == nil {
			return addr.Unmap().String()
		}
	}
	if addr, err := netip.ParseAddr(raw); err == nil {
		return addr.Unmap().String()
	}
	if ap, err := netip.ParseAddrPort(raw); err == nil {
		return ap.Addr().Unmap().String()
	}
	if host, _, err := net.SplitHostPort(raw); err == nil {
		if addr, err := netip.ParseAddr(host); err == nil {
			return addr.Unmap().String()
		}
	}
	return ""
}
