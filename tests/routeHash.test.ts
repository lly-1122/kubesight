import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildRouteHash, parseRouteFromHash } from '../src/lib/routeHash.ts';

describe('parseRouteFromHash', () => {
  it('parses canonical routes and defaults empty/unknown hashes to overview', () => {
    assert.deepEqual(parseRouteFromHash(''), { tab: 'overview' });
    assert.deepEqual(parseRouteFromHash('#'), { tab: 'overview' });
    assert.deepEqual(parseRouteFromHash('#/overview'), { tab: 'overview' });
    assert.deepEqual(parseRouteFromHash('#/approvals'), { tab: 'approvals' });
    assert.deepEqual(parseRouteFromHash('#/logs'), { tab: 'logs' });
    assert.deepEqual(parseRouteFromHash('#/cluster'), { tab: 'cluster' });
    assert.deepEqual(parseRouteFromHash('#/chat'), { tab: 'chat' });
    assert.deepEqual(parseRouteFromHash('#/unknown-route'), { tab: 'overview' });
  });

  it('handles trailing slashes and query parameters on deep links (e.g. Telegram approvals link)', () => {
    assert.deepEqual(parseRouteFromHash('#/approvals/'), { tab: 'approvals' });
    assert.deepEqual(parseRouteFromHash('#/approvals?from=tg'), { tab: 'approvals' });
    assert.deepEqual(parseRouteFromHash('#/approvals/?from=tg'), { tab: 'approvals' });
    assert.deepEqual(parseRouteFromHash('#/chat/'), { tab: 'chat' });
  });

  it('decodes chat session deep links and never throws on malformed percent-encoding', () => {
    assert.deepEqual(parseRouteFromHash('#/chat/01a215ad-b681'), {
      tab: 'chat',
      sessionId: '01a215ad-b681',
    });
    assert.deepEqual(parseRouteFromHash('#/chat/sess%20id?foo=1'), {
      tab: 'chat',
      sessionId: 'sess id',
    });
    assert.deepEqual(parseRouteFromHash('#/chat/%E0%A4%A'), {
      tab: 'chat',
      sessionId: undefined,
    });
  });
});

describe('buildRouteHash', () => {
  it('builds canonical hash paths', () => {
    assert.equal(buildRouteHash('overview'), '#/overview');
    assert.equal(buildRouteHash('approvals'), '#/approvals');
    assert.equal(buildRouteHash('logs'), '#/logs');
    assert.equal(buildRouteHash('cluster'), '#/cluster');
    assert.equal(buildRouteHash('chat'), '#/chat');
    assert.equal(buildRouteHash('chat', 'sess 1'), '#/chat/sess%201');
    assert.equal(buildRouteHash('approvals', 'sess-ignored'), '#/approvals');
  });
});
