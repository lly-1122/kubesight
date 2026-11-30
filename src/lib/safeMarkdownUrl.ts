const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/**
 * Defense-in-depth URL sanitizer for Markdown links.
 * Allows only relative paths (`/`, `#`, `./`, `../`) and explicit http/https/mailto protocols.
 * Blocks javascript:, data:, vbscript:, file:, and control-character obfuscated schemes.
 */
export function sanitizeMarkdownHref(rawHref?: string | null): string | null {
  if (!rawHref) return null;
  // Strip ASCII control chars & whitespace that browsers ignore when parsing schemes
  let cleaned = '';
  for (let i = 0; i < rawHref.length; i += 1) {
    const code = rawHref.charCodeAt(i);
    if (code > 0x1f && code !== 0x7f) {
      cleaned += rawHref[i];
    }
  }
  cleaned = cleaned.trim();
  if (!cleaned) return null;

  if (
    cleaned.startsWith('/') &&
    !cleaned.startsWith('//')
  ) {
    return cleaned;
  }
  if (cleaned.startsWith('#') || cleaned.startsWith('./') || cleaned.startsWith('../')) {
    return cleaned;
  }

  try {
    const parsed = new URL(cleaned);
    if (SAFE_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
      return cleaned;
    }
    return null;
  } catch {
    return null;
  }
}
