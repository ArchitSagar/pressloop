import { describe, expect, it } from 'vitest';
import vectors from './vectors/outbox.json';
import { OUTBOX_EVENTS, OUTBOX_STATUSES, canEditOutbox, massChangeGuard, matchSent, nextOutboxStatus, normSubject, type OutboxEvent, type OutboxStatus, type SentCandidate, type SentRow } from '../src/outbox';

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
