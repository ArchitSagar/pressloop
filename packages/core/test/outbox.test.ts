import { describe, expect, it } from 'vitest';
import vectors from './vectors/outbox.json';
import { BRIDGE_STALE_MINUTES, DRAFT_STUCK_MINUTES, OUTBOX_EVENTS, bridgeAge, bridgeFacts, draftStuck, previewDocument, OUTBOX_STATUSES, canEditOutbox, massChangeGuard, matchSent, nextOutboxStatus, normSubject, type OutboxEvent, type OutboxStatus, type SentCandidate, type SentRow } from '../src/outbox';

describe('nextOutboxStatus', () => {
  const allowed = new Map(vectors.transitions.map(([f, e, t]) => [`${f}|${e}`, t]));
  const froms: (OutboxStatus | null)[] = [null, ...OUTBOX_STATUSES];
  for (const from of froms) {
    for (const ev of OUTBOX_EVENTS) {
      it(`${from ?? 'new'} + ${ev}`, () => {
        expect(nextOutboxStatus(from, ev as OutboxEvent)).toBe(allowed.get(`${from}|${ev}`) ?? null);
      });
    }
  }
  it('terminal statuses accept nothing', () => {
    for (const s of ['sent', 'cancelled', 'failed'] as const) for (const ev of OUTBOX_EVENTS) expect(nextOutboxStatus(s, ev)).toBeNull();
  });
  it('allows content edits only before the mail leaves', () => {
    expect(OUTBOX_STATUSES.filter(canEditOutbox)).toEqual(['draft_requested', 'gmail_draft']);
  });
});

describe('matchSent', () => {
  for (const v of vectors.matchSent) it(v.name, () => expect(matchSent(v.row as SentRow, v.candidates as SentCandidate[])).toEqual(v.expect));
});

describe('normSubject', () => {
  for (const [input, out] of vectors.normSubject) it(JSON.stringify(input), () => expect(normSubject(input!)).toBe(out));
});

describe('massChangeGuard', () => {
  for (const [tracked, missing, expected] of vectors.guard) it(`${tracked} tracked, ${missing} missing`, () => expect(massChangeGuard(tracked as number, missing as number)).toBe(expected));
});

describe('draftStuck', () => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  const row = (over: Partial<{ status: OutboxStatus; createdAt: string; mode: string }> = {}) => ({ status: 'draft_requested' as OutboxStatus, createdAt: '2026-12-15T11:40:00Z', ...over });
  it('is false while the bridge still has time', () => expect(draftStuck(row({ createdAt: '2026-12-15T11:55:00Z' }), now)).toBe(false));
  it('is true after ten minutes in draft_requested', () => {
    expect(DRAFT_STUCK_MINUTES).toBe(10);
    expect(draftStuck(row({ createdAt: '2026-12-15T11:50:00Z' }), now)).toBe(true);
  });
  it('is false for any other status', () => expect(draftStuck(row({ status: 'gmail_draft' }), now)).toBe(false));
  it('is false for a date it cannot read', () => expect(draftStuck(row({ createdAt: 'nope' }), now)).toBe(false));
});

describe('bridgeAge', () => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  it('says never seen when there is no heartbeat', () => expect(bridgeAge(null, now)).toEqual({ state: 'never', text: 'Never seen. The bridge is not running.' }));
  it('says how many minutes ago, and is healthy within the window', () => {
    expect(bridgeAge('2026-12-15T11:56:00Z', now)).toEqual({ state: 'ok', text: 'Last seen 4 minutes ago.' });
    expect(bridgeAge('2026-12-15T11:59:40Z', now)).toEqual({ state: 'ok', text: 'Last seen just now.' });
    expect(bridgeAge('2026-12-15T11:59:00Z', now).text).toBe('Last seen 1 minute ago.');
  });
  it('is stale after the window and counts hours and days', () => {
    expect(BRIDGE_STALE_MINUTES).toBe(15);
    expect(bridgeAge('2026-12-15T11:40:00Z', now)).toEqual({ state: 'stale', text: 'Last seen 20 minutes ago. It should run every 5 minutes.' });
    expect(bridgeAge('2026-12-15T09:00:00Z', now).text).toContain('3 hours ago');
    expect(bridgeAge('2026-12-12T12:00:00Z', now).text).toContain('3 days ago');
  });
});

describe('previewDocument', () => {
  const doc = previewDocument('<p>Hi</p><a href="https://app.test/v/x">Tap</a>');
  it('opens every link in a new tab so the preview never navigates itself', () => expect(doc).toContain('<base target="_blank">'));
  it('keeps wide content inside a narrow dialog', () => {
    expect(doc).toMatch(/img,\s*table\s*\{[^}]*max-width:\s*100%/);
    expect(doc).toMatch(/overflow-wrap:\s*anywhere/);
    expect(doc).toContain('name="viewport"');
  });
  it('puts the mail body in the page and adds no script', () => {
    expect(doc).toContain('<p>Hi</p><a href="https://app.test/v/x">Tap</a>');
    expect(doc).not.toMatch(/<script/i);
  });
  it('shows a plain notice for an empty body instead of a blank frame', () => expect(previewDocument('  ')).toContain('This email has no text yet.'));
});

describe('bridgeFacts', () => {
  const beat = (at: string, ok = true) => ({ at, action: 'bridge_heartbeat', detail: { ok } });
  const err = (at: string) => ({ at, action: 'bridge.error', detail: { where: 'tickDrafts', message: 'Gmail quota' } });
  it('has nothing for a bridge that never ran', () => expect(bridgeFacts([])).toEqual({ lastSeenIso: null, error: null }));
  it('reports the last heartbeat', () => expect(bridgeFacts([beat('2026-12-15T10:00:00Z')]).lastSeenIso).toBe('2026-12-15T10:00:00Z'));
  it('keeps a failure that no good run followed', () => {
    expect(bridgeFacts([beat('2026-12-15T10:00:00Z', false), err('2026-12-15T10:00:00Z')]).error).toEqual({ at: '2026-12-15T10:00:00Z', where: 'tickDrafts', message: 'Gmail quota' });
  });
  it('drops a failure that a later good run followed', () => {
    expect(bridgeFacts([beat('2026-12-15T10:05:00Z'), err('2026-12-15T10:00:00Z')]).error).toBeNull();
  });
  it('survives a malformed detail', () => {
    expect(bridgeFacts([{ at: '2026-12-15T10:00:00Z', action: 'bridge.error', detail: 'x' }]).error?.message).toBe('Unknown error');
  });
});
