import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatRetryCountdown, isProtectedApiUrl } from '../src/lib/authApi.ts';
import { sanitizeMarkdownHref } from '../src/lib/safeMarkdownUrl.ts';

describe('authApi route classification and countdown formatting', () => {
  it('identifies protected backend API routes accurately', () => {
    assert.equal(isProtectedApiUrl('/api/sessions'), true);
    assert.equal(isProtectedApiUrl('/prom/api/v1/query?query=up'), true);
    assert.equal(isProtectedApiUrl('/dispatcher/alerts'), true);
    assert.equal(isProtectedApiUrl('/guard/status'), true);
    assert.equal(isProtectedApiUrl('/core/v1/logs/query'), true);
    assert.equal(isProtectedApiUrl('/headlamp/clusters/main/api/v1/pods'), true);

    assert.equal(isProtectedApiUrl('/auth/status'), false);
    assert.equal(isProtectedApiUrl('/auth/login'), false);
    assert.equal(isProtectedApiUrl('/assets/index.js'), false);
    assert.equal(isProtectedApiUrl(''), false);
  });

  it('formats lockout countdown durations cleanly', () => {
    assert.equal(formatRetryCountdown(0), '0 秒');
    assert.equal(formatRetryCountdown(45), '45 秒');
    assert.equal(formatRetryCountdown(60), '1 分钟');
    assert.equal(formatRetryCountdown(305), '5 分 5 秒');
  });

  it('sanitizes Markdown link hrefs against javascript/data/vbscript XSS schemes', () => {
    assert.equal(sanitizeMarkdownHref('https://kubernetes.io/docs'), 'https://kubernetes.io/docs');
    assert.equal(sanitizeMarkdownHref('http://example.com'), 'http://example.com');
    assert.equal(sanitizeMarkdownHref('/#/overview'), '/#/overview');
    assert.equal(sanitizeMarkdownHref('#section-1'), '#section-1');

    assert.equal(sanitizeMarkdownHref('javascript:alert(1)'), null);
    assert.equal(sanitizeMarkdownHref('  JaVaScRiPt:alert(document.domain)'), null);
    assert.equal(sanitizeMarkdownHref('java\tscript:alert(1)'), null);
    assert.equal(sanitizeMarkdownHref('data:text/html,<script>alert(1)</script>'), null);
    assert.equal(sanitizeMarkdownHref('vbscript:msgbox(1)'), null);
    assert.equal(sanitizeMarkdownHref('//evil.example/phish'), null);
  });
});
