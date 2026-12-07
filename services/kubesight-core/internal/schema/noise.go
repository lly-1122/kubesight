package schema

import (
	"path"
	"strings"
)

// NoiseConfig allows operators to append extra static prefixes or internal poll rules
// on top of KubeSight's built-in defaults.
type NoiseConfig struct {
	ExtraStaticPrefixes []string
	ExtraPollPaths      []string
	ExtraPollPrefixes   []string
}

// NoiseRulesSnapshot is returned by GET /api/v1/logs/schema so the UI can display
// transparent tooltips explaining what the two quick noise-exclusion chips hide.
type NoiseRulesSnapshot struct {
	StaticPrefixes         []string `json:"static_prefixes"`
	StaticExtensions       []string `json:"static_extensions"`
	PollExactPaths         []string `json:"poll_exact_paths"`
	PollPrefixes           []string `json:"poll_prefixes"`
	ReadOnlyPostPollPaths  []string `json:"readonly_post_poll_paths"`
	ProbeUserAgentPrefixes []string `json:"probe_user_agent_prefixes"`
	SafeMethodsOnly        []string `json:"safe_methods_only"`
}

// NoiseClassifier deterministically tags static assets and KubeSight internal polling
// traffic during ingest so queries and charts stay clean and fast.
type NoiseClassifier struct {
	staticPrefixes   []string
	staticExtensions map[string]struct{}
	staticExtList    []string
	pollExactPaths   map[string]struct{}
	pollExactList    []string
	pollPrefixes     []string
	readOnlyPostPoll map[string]struct{}
	readOnlyPostList []string
}

var (
	defaultStaticPrefixes = []string{
		"/assets/",
		"/static/",
		"/fonts/",
		"/icons/",
		"/favicon",
	}

	defaultStaticExtensions = []string{
		".js", ".mjs", ".css", ".map",
		".png", ".jpg", ".jpeg", ".gif", ".svg", ".ico", ".webp", ".avif",
		".woff", ".woff2", ".ttf", ".eot", ".otf",
		".wasm",
	}

	defaultPollExactPaths = []string{
		"/_auth_verify",
		"/auth/status",
		"/healthz",
		"/readyz",
		"/livez",
		"/metrics",
		"/prom/api/v1/query",
		"/prom/api/v1/query_range",
		"/prom/api/v1/alerts",
		"/prom/api/v1/rules",
		"/prom/api/v1/targets",
		"/dispatcher/alerts",
		"/dispatcher/am/alerts",
		"/dispatcher/am/silences",
		"/guard/status",
		"/aegis/status",
	}

	defaultPollPrefixes = []string{
		"/headlamp/clusters/",
		"/core/v1/logs/",
		"/api/v1/logs/",
	}

	// KubeSight's own Log Insights read-only query endpoints are typically invoked via POST JSON.
	// Only these exact read-only endpoints may be tagged is_internal_poll on POST; all other
	// mutating methods/paths are strictly excluded from noise classification.
	defaultReadOnlyPostPollPaths = []string{
		"/core/v1/logs/query",
		"/core/v1/logs/hits",
		"/core/v1/logs/facets",
		"/core/v1/logs/summary",
		"/api/v1/logs/query",
		"/api/v1/logs/hits",
		"/api/v1/logs/facets",
		"/api/v1/logs/summary",
	}
)

// NewNoiseClassifier constructs a NoiseClassifier with KubeSight defaults plus any optional overrides.
func NewNoiseClassifier(cfg NoiseConfig) *NoiseClassifier {
	staticPrefixes := make([]string, 0, len(defaultStaticPrefixes)+len(cfg.ExtraStaticPrefixes))
	seenSP := make(map[string]struct{})
	for _, p := range append(append([]string{}, defaultStaticPrefixes...), cfg.ExtraStaticPrefixes...) {
		p = strings.ToLower(strings.TrimSpace(p))
		if p == "" {
			continue
		}
		if _, ok := seenSP[p]; !ok {
			seenSP[p] = struct{}{}
			staticPrefixes = append(staticPrefixes, p)
		}
	}

	extMap := make(map[string]struct{}, len(defaultStaticExtensions))
	extList := make([]string, 0, len(defaultStaticExtensions))
	for _, ext := range defaultStaticExtensions {
		extMap[ext] = struct{}{}
		extList = append(extList, ext)
	}

	pollExact := make(map[string]struct{}, len(defaultPollExactPaths)+len(cfg.ExtraPollPaths))
	pollExactList := make([]string, 0, len(defaultPollExactPaths)+len(cfg.ExtraPollPaths))
	for _, p := range append(append([]string{}, defaultPollExactPaths...), cfg.ExtraPollPaths...) {
		p = normalizeRulePath(p)
		if p == "" {
			continue
		}
		if _, ok := pollExact[p]; !ok {
			pollExact[p] = struct{}{}
			pollExactList = append(pollExactList, p)
		}
	}

	pollPrefixes := make([]string, 0, len(defaultPollPrefixes)+len(cfg.ExtraPollPrefixes))
	seenPP := make(map[string]struct{})
	for _, p := range append(append([]string{}, defaultPollPrefixes...), cfg.ExtraPollPrefixes...) {
		p = strings.ToLower(strings.TrimSpace(p))
		if p == "" {
			continue
		}
		if _, ok := seenPP[p]; !ok {
			seenPP[p] = struct{}{}
			pollPrefixes = append(pollPrefixes, p)
		}
	}

	readOnlyPostMap := make(map[string]struct{}, len(defaultReadOnlyPostPollPaths))
	readOnlyPostList := make([]string, 0, len(defaultReadOnlyPostPollPaths))
	for _, p := range defaultReadOnlyPostPollPaths {
		p = normalizeRulePath(p)
		readOnlyPostMap[p] = struct{}{}
		readOnlyPostList = append(readOnlyPostList, p)
	}

	return &NoiseClassifier{
		staticPrefixes:   staticPrefixes,
		staticExtensions: extMap,
		staticExtList:    extList,
		pollExactPaths:   pollExact,
		pollExactList:    pollExactList,
		pollPrefixes:     pollPrefixes,
		readOnlyPostPoll: readOnlyPostMap,
		readOnlyPostList: readOnlyPostList,
	}
}

// Classify returns (isStatic, isInternalPoll) for an HTTP method and normalized URL path.
//
// Security invariants:
//  1. Paths containing traversal markers ("..", "%2e", "\", "%5c") are NEVER marked as noise
//     so LFI/traversal probes against /assets/../../etc/passwd cannot evade visibility.
//  2. Mutating HTTP methods (PUT/PATCH/DELETE and POST on non-read-only paths) are NEVER
//     marked as noise. Only KubeSight's explicit read-only log-query POST endpoints may be
//     tagged is_internal_poll.
func (c *NoiseClassifier) Classify(method, reqPath string) (isStatic bool, isInternalPoll bool) {
	if c == nil || reqPath == "" {
		return false, false
	}

	// Strip any residual query string defensively.
	cleanPath := reqPath
	if idx := strings.IndexByte(cleanPath, '?'); idx >= 0 {
		cleanPath = cleanPath[:idx]
	}
	lowerPath := strings.ToLower(strings.TrimSpace(cleanPath))
	if lowerPath == "" || hasSuspiciousTraversal(lowerPath) {
		return false, false
	}

	upperMethod := strings.ToUpper(strings.TrimSpace(method))
	exactKey := normalizeRulePath(lowerPath)

	if upperMethod == "POST" {
		if _, ok := c.readOnlyPostPoll[exactKey]; ok {
			return false, true
		}
		return false, false
	}

	if !isSafeReadMethod(upperMethod) {
		return false, false
	}

	// 1. Static asset check.
	for _, prefix := range c.staticPrefixes {
		if strings.HasPrefix(lowerPath, prefix) {
			isStatic = true
			break
		}
	}
	if !isStatic {
		ext := path.Ext(lowerPath)
		if _, ok := c.staticExtensions[ext]; ok {
			isStatic = true
		}
	}

	// 2. Internal poll / probe check.
	if _, ok := c.pollExactPaths[exactKey]; ok {
		isInternalPoll = true
	} else {
		for _, prefix := range c.pollPrefixes {
			if strings.HasPrefix(lowerPath, prefix) {
				isInternalPoll = true
				break
			}
		}
	}

	return isStatic, isInternalPoll
}

// ClassifyWithUA extends Classify with Kubernetes health-probe User-Agent detection
// (e.g. `kube-probe/1.31`), still enforcing the exact same traversal and safe-method
// security invariants so mutating or adversarial requests are never hidden.
func (c *NoiseClassifier) ClassifyWithUA(method, reqPath, userAgent string) (isStatic bool, isInternalPoll bool) {
	isStatic, isInternalPoll = c.Classify(method, reqPath)
	if isInternalPoll || c == nil || reqPath == "" {
		return isStatic, isInternalPoll
	}

	cleanPath := reqPath
	if idx := strings.IndexByte(cleanPath, '?'); idx >= 0 {
		cleanPath = cleanPath[:idx]
	}
	lowerPath := strings.ToLower(strings.TrimSpace(cleanPath))
	if lowerPath == "" || hasSuspiciousTraversal(lowerPath) || !isSafeReadMethod(method) {
		return isStatic, false
	}

	lowerUA := strings.ToLower(strings.TrimSpace(userAgent))
	if lowerUA == "kube-probe" || strings.HasPrefix(lowerUA, "kube-probe/") {
		return isStatic, true
	}
	return isStatic, false
}

// RulesSnapshot returns a copy of active noise classification rules for schema metadata endpoints.
func (c *NoiseClassifier) RulesSnapshot() NoiseRulesSnapshot {
	if c == nil {
		return NoiseRulesSnapshot{}
	}
	return NoiseRulesSnapshot{
		StaticPrefixes:         append([]string(nil), c.staticPrefixes...),
		StaticExtensions:       append([]string(nil), c.staticExtList...),
		PollExactPaths:         append([]string(nil), c.pollExactList...),
		PollPrefixes:           append([]string(nil), c.pollPrefixes...),
		ReadOnlyPostPollPaths:  append([]string(nil), c.readOnlyPostList...),
		ProbeUserAgentPrefixes: []string{"kube-probe/"},
		SafeMethodsOnly:        []string{"GET", "HEAD", "OPTIONS"},
	}
}

func hasSuspiciousTraversal(lowerPath string) bool {
	return strings.Contains(lowerPath, "..") ||
		strings.Contains(lowerPath, "%2e") ||
		strings.Contains(lowerPath, `\`) ||
		strings.Contains(lowerPath, "%5c")
}

func isSafeReadMethod(method string) bool {
	switch strings.ToUpper(strings.TrimSpace(method)) {
	case "", "GET", "HEAD", "OPTIONS":
		return true
	default:
		return false
	}
}

func normalizeRulePath(p string) string {
	p = strings.ToLower(strings.TrimSpace(p))
	if p == "" {
		return ""
	}
	if len(p) > 1 {
		p = strings.TrimRight(p, "/")
	}
	return p
}
