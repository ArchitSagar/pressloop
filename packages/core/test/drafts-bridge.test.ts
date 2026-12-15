import { describe, expect, it } from 'vitest';
import vectors from './vectors/outbox.json';
import { World, type Row } from './support/gasWorld';

const audits = (w: World, action: string) => w.tables.audit_log!.filter((a) => a.action === action).length;
const notes = (w: World) => w.tables.notifications!.map((n) => String(n.dedupe_key));

/** Runs the tick, then proves that two more runs change nothing at all. */
function runThreeTimes(w: World) {
  w.run('outboxTick');
  const after = w.snapshot();
  w.run('outboxTick');
  w.run('outboxTick');
  expect(w.snapshot()).toBe(after);
}

describe('Drafts.gs rules match the shared vectors', () => {
  const w = new World();
  it('nextOutboxStatus', () => {
    for (const [from, ev, to] of vectors.transitions) expect(w.run('nextOutboxStatus', from, ev)).toBe(to);
    expect(w.run('nextOutboxStatus', 'sent', 'cancel')).toBeNull();
    expect(w.run('nextOutboxStatus', 'gmail_draft', 'confirm')).toBeNull();
  });
  it('matchSent', () => {
    for (const v of vectors.matchSent) expect(JSON.parse(JSON.stringify(w.run('matchSent', v.row, v.candidates)))).toEqual(v.expect);
  });
  it('normSubject', () => {
    for (const [input, out] of vectors.normSubject) expect(w.run('normSubject', input)).toBe(out);
  });
  it('massChangeGuard', () => {
    for (const [tracked, missing, expected] of vectors.guard) expect(w.run('massChangeGuard', tracked, missing)).toBe(expected);
  });
});

describe('outboxTick', () => {
  it('creates one real draft per queued email and does nothing on the next two runs', () => {
    const w = new World();
    const rows = [w.queue(), w.queue(), w.queue()];
    runThreeTimes(w);
    expect(w.drafts.size).toBe(3);
    for (const r of rows) {
      const row = w.row(String(r.id));
      expect(row.status).toBe('gmail_draft');
      expect(w.drafts.has(String(row.gmail_draft_id))).toBe(true);
      expect(row.gmail_thread_id).toBeTruthy();
      expect(row.gmail_hash).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(audits(w, 'outbox.draft_created')).toBe(3);
  });

  it('sends THAT draft once when the app asks, stamps quote_requests, and never sends twice', () => {
    const w = new World();
    const r = w.queue();
    w.run('outboxTick');
    const draftId = String(w.row(String(r.id)).gmail_draft_id);
    Object.assign(w.row(String(r.id)), { status: 'send_requested' });
    runThreeTimes(w);
    expect(w.sent).toHaveLength(1);
    expect(w.drafts.size).toBe(0);
    const row = w.row(String(r.id));
    expect(row).toMatchObject({ status: 'sent', sent_via: 'bridge' });
    expect(row.gmail_draft_id).toBe(draftId);
    expect(w.tables.quote_requests![0]!.sent_at).toBe(row.sent_at);
    expect(audits(w, 'outbox.sent')).toBe(1);
  });

  it('notices a draft sent from Gmail when exactly one Sent message matches', () => {
    const w = new World();
    const r = w.queue();
    w.run('outboxTick');
    w.gmailSend(String(w.row(String(r.id)).gmail_draft_id));
    runThreeTimes(w);
    expect(w.row(String(r.id))).toMatchObject({ status: 'sent', sent_via: 'gmail_detected' });
    expect(w.sent).toHaveLength(1);
    expect(audits(w, 'outbox.sent_detected')).toBe(1);
    expect(w.tables.quote_requests![0]!.sent_at).toBeTruthy();
  });

  it('never auto-marks sent when two Sent messages match, asks the owner instead, once', () => {
    const w = new World();
    const r = w.queue();
    w.run('outboxTick');
    const row = w.row(String(r.id));
    const gone = w.drafts.get(String(row.gmail_draft_id))!;
    w.drafts.delete(gone.id);
    w.sent.push({ id: 's-a', threadId: String(row.gmail_thread_id), to: String(row.to_email), subject: String(row.subject), dateMs: Date.now(), from: 'owner@press.test' });
    w.sent.push({ id: 's-b', threadId: 'other', to: String(row.to_email), subject: `Re: ${String(row.subject)}`, dateMs: Date.now(), from: 'owner@press.test' });
    runThreeTimes(w);
    expect(w.row(String(r.id)).status).toBe('draft_missing');
    expect(notes(w)).toEqual([`missing:${String(r.id)}`]);
    expect(w.pushSweeps).toBe(1);
  });

  it('marks a vanished draft with no Sent match as draft_missing', () => {
    const w = new World();
    const r = w.queue();
    w.run('outboxTick');
    w.drafts.clear();
    runThreeTimes(w);
    expect(w.row(String(r.id)).status).toBe('draft_missing');
    expect(audits(w, 'outbox.draft_missing')).toBe(1);
  });

  it('searches Sent with epoch seconds, not a calendar date', () => {
    const w = new World();
    const r = w.queue();
    w.run('outboxTick');
    w.drafts.clear();
    w.run('outboxTick');
    const q = w.searches[0]!;
    expect(q).toMatch(/after:\d{10}$/);
    expect(Number(q.split('after:')[1])).toBe(Math.floor(Date.parse(String(r.created_at)) / 1000));
  });

  it('does not duplicate the draft when the run crashes right after createDraft', () => {
    const w = new World();
    const r = w.queue();
    let failed = false;
    w.failPatch = (_p, body) => { if (body.status === 'gmail_draft' && !failed) { failed = true; return true; } return false; };
    w.run('outboxTick');
    expect(w.drafts.size).toBe(1);
    expect(w.row(String(r.id)).status).toBe('draft_requested');
    expect(w.row(String(r.id)).claimed_at).toBeTruthy();
    runThreeTimes(w);
    expect(w.drafts.size).toBe(1);
    expect(w.row(String(r.id)).status).toBe('gmail_draft');
  });

  it('does not send twice when the run crashes right after draft.send()', () => {
    const w = new World();
    const r = w.queue();
    w.run('outboxTick');
    Object.assign(w.row(String(r.id)), { status: 'send_requested' });
    let failed = false;
    w.failPatch = (_p, body) => { if (body.status === 'sent' && !failed) { failed = true; return true; } return false; };
    w.run('outboxTick');
    expect(w.sent).toHaveLength(1);
    runThreeTimes(w);
    expect(w.sent).toHaveLength(1);
    expect(w.row(String(r.id))).toMatchObject({ status: 'sent', sent_via: 'gmail_detected' });
  });

  it('changes nothing when many drafts vanish at once, and says so once', () => {
    const w = new World();
    const rows = Array.from({ length: 6 }, () => w.queue());
    w.run('outboxTick');
    expect(w.drafts.size).toBe(6);
    w.drafts.clear();
    runThreeTimes(w);
    for (const r of rows) expect(w.row(String(r.id)).status).toBe('gmail_draft');
    expect(audits(w, 'outbox.guard')).toBe(1);
    expect(notes(w)).toHaveLength(1);
    expect(w.searches).toHaveLength(0);
  });

  it('does nothing when another run holds the lock', () => {
    const w = new World();
    w.queue();
    w.lockHeld = true;
    w.run('outboxTick');
    expect(w.requests).toBe(0);
    expect(w.drafts.size).toBe(0);
  });

  it('pulls an edit made in Gmail', () => {
    const w = new World();
    const r = w.queue();
    w.run('outboxTick');
    w.gmailEdit(String(w.row(String(r.id)).gmail_draft_id), { subject: 'Quote PO1 (revised)' });
    runThreeTimes(w);
    expect(w.row(String(r.id)).subject).toBe('Quote PO1 (revised)');
    expect(w.row(String(r.id)).app_rev).toBe(0);
    expect(audits(w, 'outbox.gmail_edit_pulled')).toBe(1);
  });

  it('pushes an app edit to the same draft while Gmail is untouched', () => {
    const w = new World();
    const r = w.queue();
    w.run('outboxTick');
    const draftId = String(w.row(String(r.id)).gmail_draft_id);
    Object.assign(w.row(String(r.id)), { subject: 'Quote PO1 v2', app_rev: 1 });
    runThreeTimes(w);
    expect(w.drafts.get(draftId)!.subject).toBe('Quote PO1 v2');
    expect(w.row(String(r.id))).toMatchObject({ synced_rev: 1, gmail_draft_id: draftId });
    expect(w.drafts.size).toBe(1);
  });

  it('keeps the Gmail copy and stores the app copy when both sides were edited, and blocks sending', () => {
    const w = new World();
    const r = w.queue();
    w.run('outboxTick');
    const id = String(r.id);
    w.gmailEdit(String(w.row(id).gmail_draft_id), { subject: 'From Gmail' });
    Object.assign(w.row(id), { subject: 'From app', app_rev: 1, status: 'send_requested' });
    runThreeTimes(w);
    const row = w.row(id);
    expect(row.subject).toBe('From Gmail');
    expect(row.status).toBe('gmail_draft');
    expect((row.conflict as Row).subject).toBe('From app');
    expect(w.sent).toHaveLength(0);
    expect(notes(w)).toEqual([`conflict:${id}:1`]);
  });

  it('removes the Gmail draft of a cancelled email, once', () => {
    const w = new World();
    const r = w.queue();
    w.run('outboxTick');
    Object.assign(w.row(String(r.id)), { status: 'cancelled' });
    runThreeTimes(w);
    expect(w.drafts.size).toBe(0);
    expect(w.row(String(r.id)).gmail_draft_id).toBeNull();
  });

  it('marks an email failed after five failed tries and says so once', () => {
    const w = new World();
    const r = w.queue();
    w.createDraftFails = true;
    for (let n = 0; n < 7; n++) w.run('outboxTick');
    expect(w.row(String(r.id))).toMatchObject({ status: 'failed', attempts: 5 });
    expect(notes(w)).toEqual([`failed:${String(r.id)}`]);
  });

  it('warns when a draft marked sent by hand is still in Gmail drafts after 30 minutes', () => {
    const w = new World();
    const r = w.queue();
    w.run('outboxTick');
    Object.assign(w.row(String(r.id)), { status: 'sent', sent_via: 'gmail_manual', sent_at: new Date(Date.now() - 31 * 60_000).toISOString() });
    runThreeTimes(w);
    expect(notes(w)).toEqual([`unconfirmed:${String(r.id)}`]);
    expect(audits(w, 'outbox.unconfirmed')).toBe(1);
  });

  it('keeps links readable in the plain-text copy', () => {
    const w = new World();
    expect(w.run('htmlToPlain', '<p>Hi</p><a href="https://app.test/v/abc" style="x">Tap when done: Printed</a>')).toContain('Tap when done: Printed: https://app.test/v/abc');
  });
});

describe('Push.gs', () => {
  it.each([
    ['/#today', true],
    ['/#po/BTPO260005', true],
    ['/?x=1&y=2#tracker', true],
    ['//evil.example', false],
    ['/\\evil.example', false],
    ['/\t/evil.example', false],
    ['/\n/evil.example', false],
    ['/ /evil.example', false],
    ['https://evil.example', false],
    ['javascript:alert(1)', false],
    ['', false],
    [undefined, false],
    ['/' + 'a'.repeat(300), false],
  ])('isSafeAppPath(%j) is %s', (url, ok) => {
    expect(new World().run('isSafeAppPath', url)).toBe(ok);
  });

  it('stores a hostile url as /#today', () => {
    const w = new World();
    w.run('notify', 'draft_attention', 'T', 'B', '/\\evil.example', 'k1');
    w.run('notify', 'draft_attention', 'T', 'B', '//evil.example', 'k2');
    expect(w.tables.notifications!.map((n) => n.url)).toEqual(['/#today', '/#today']);
  });

  it('calls push-dispatch with the hook secret only, never the service key', () => {
    const w = new World();
    w.run('pushSweep');
    expect(w.sweepHeaders).toHaveLength(1);
    expect(Object.keys(w.sweepHeaders[0]!).map((k) => k.toLowerCase())).toEqual(['x-push-secret']);
    expect(JSON.stringify(w.sweepHeaders)).not.toContain('"k"');
  });
});

describe('Drafts.gs addresses', () => {
  it.each(['one@vendor.test', 'a.b+c@x.co.in'])('accepts %s', (a) => expect(new World().run('isPlainAddress', a)).toBe(true));
  it.each(['a@b.test, c@d.test', 'a@b.test OR in:anywhere', 'Name <a@b.test>', 'a@b.test\r\nBcc: x@y.test', '', 'nobody', 'a@b'])('refuses %j', (a) => {
    expect(new World().run('isPlainAddress', a)).toBe(false);
  });
  it('fails a queued email whose address is not a single plain address, without touching Gmail', () => {
    const w = new World();
    const r = w.queue({ to_email: 'a@vendor.test, b@other.test' });
    runThreeTimes(w);
    expect(w.drafts.size).toBe(0);
    expect(w.row(String(r.id))).toMatchObject({ status: 'failed' });
    expect(w.searches).toEqual([]);
  });
  it('searches Sent with the bare address, even when Gmail rewrote To as "Name <address>"', () => {
    const w = new World();
    const r = w.queue();
    w.run('outboxTick');
    const draftId = String(w.row(String(r.id)).gmail_draft_id);
    Object.assign(w.row(String(r.id)), { to_email: 'Vendor One <v1@vendor.test> OR in:anywhere' });
    w.gmailSend(draftId);
    w.run('outboxTick');
    expect(w.searches.at(-1)).toMatch(/^in:sent to:v1@vendor\.test after:\d+$/);
  });
});

const beats = (w: World) => w.tables.audit_log!.filter((a) => a.action === 'bridge_heartbeat');
const errors = (w: World) => w.tables.audit_log!.filter((a) => a.action === 'bridge.error');
const detail = (r: Row) => r.detail as Record<string, unknown>;

describe('bridge heartbeat and loud failures', () => {
  it('writes one heartbeat row with the time and version, and updates it on every run', () => {
    const w = new World();
    w.run('outboxTick');
    w.run('outboxTick');
    w.run('outboxTick');
    expect(beats(w)).toHaveLength(1);
    expect(detail(beats(w)[0]!)).toMatchObject({ ok: true, error: null });
    expect(String(detail(beats(w)[0]!).version)).toMatch(/^drafts-\d{4}-\d{2}-\d{2}/);
    expect(Date.parse(String(beats(w)[0]!.at))).toBeGreaterThan(Date.now() - 60_000);
    expect(errors(w)).toHaveLength(0);
  });

  it('writes a bridge.error row when tickDrafts throws, still sends approved mail, and reports the problem', () => {
    const w = new World();
    w.getDraftsFails = true;
    w.queue();
    w.tables.email_outbox!.push({ id: 'legacy1', tenant_id: 'T1', to_email: 'cust@x.test', subject: 'Old style', body_html: '<p>Hi</p>', status: 'approved', delivery_mode: 'gmail_draft' });
    expect(() => w.run('outboxTick')).toThrow(/tickDrafts/);
    expect(errors(w)).toHaveLength(1);
    expect(detail(errors(w)[0]!)).toMatchObject({ where: 'tickDrafts' });
    expect(String(detail(errors(w)[0]!).message)).toContain('Authorization is required');
    expect(detail(beats(w)[0]!)).toMatchObject({ ok: false });
    expect(String(detail(beats(w)[0]!).error)).toContain('Authorization is required');
    expect(w.legacySent).toHaveLength(1);
    expect(w.lockHeld).toBe(false);
  });

  it('keeps one error row for a failure that repeats every five minutes', () => {
    const w = new World();
    w.getDraftsFails = true;
    for (let n = 0; n < 3; n++) expect(() => w.run('outboxTick')).toThrow();
    expect(errors(w)).toHaveLength(1);
  });

  it('records a Supabase failure on the very first request of tickDrafts', () => {
    const w = new World();
    w.failGet = (path) => path.includes('/email_outbox') && path.includes('delivery_mode=eq.gmail_draft');
    expect(() => w.run('outboxTick')).toThrow();
    expect(String(detail(errors(w)[0]!).message)).toContain('email_outbox');
  });

  it('refuses to run without its settings and says which one is missing', () => {
    const w = new World();
    delete w.props.TENANT_ID;
    expect(() => w.run('tickDrafts')).toThrow(/TENANT_ID/);
  });

  it('does not write a heartbeat when another run holds the lock', () => {
    const w = new World();
    w.lockHeld = true;
    w.run('outboxTick');
    expect(beats(w)).toHaveLength(0);
  });
});

describe('the old sendApproved trigger', () => {
  it('runs the whole tick, so an un-reinstalled bridge still makes drafts', () => {
    const w = new World();
    const r = w.queue();
    w.run('sendApproved');
    expect(w.row(String(r.id)).status).toBe('gmail_draft');
    expect(beats(w)).toHaveLength(1);
  });
  it('is safe to run together with outboxTick and changes nothing the second time', () => {
    const w = new World();
    w.queue();
    w.run('sendApproved');
    const after = w.snapshot();
    w.run('outboxTick');
    w.run('sendApproved');
    expect(w.snapshot()).toBe(after);
    expect(w.drafts.size).toBe(1);
  });
  it('sends approved mail once through either entry', () => {
    const w = new World();
    w.tables.email_outbox!.push({ id: 'legacy1', tenant_id: 'T1', to_email: 'cust@x.test', subject: 'Old style', body_html: '<p>Hi</p>', status: 'approved', delivery_mode: 'gmail_draft' });
    w.run('sendApproved');
    w.run('outboxTick');
    expect(w.legacySent).toHaveLength(1);
  });
  it('still works when Drafts.gs is not installed', () => {
    const w = new World(['Code.gs', 'Push.gs']);
    w.tables.email_outbox!.push({ id: 'legacy1', tenant_id: 'T1', to_email: 'cust@x.test', subject: 'Old style', body_html: '<p>Hi</p>', status: 'approved', delivery_mode: 'gmail_draft' });
    w.run('sendApproved');
    expect(w.legacySent).toHaveLength(1);
  });
});

describe('bridgeCheck', () => {
  const lines = (w: World) => String(w.run('bridgeCheck'));
  it('says OK when everything is in place, and counts what it made', () => {
    const w = new World();
    w.queue();
    const report = lines(w);
    expect(report).toMatch(/VERDICT: OK/);
    expect(report).toContain('Waiting for the bridge before: 1');
    expect(report).toContain('Waiting for the bridge after: 0');
    expect(w.drafts.size).toBe(1);
  });
  it('names the missing trigger and tells the owner to run install()', () => {
    const w = new World();
    w.triggers = ['pullInbox', 'sendApproved'];
    expect(lines(w)).toMatch(/VERDICT: TRIGGER MISSING: run install\(\)/);
  });
  it('names a Script Property that is not set, never its value', () => {
    const w = new World();
    delete w.props.TENANT_ID;
    const report = lines(w);
    expect(report).toMatch(/VERDICT: SETTINGS MISSING: TENANT_ID/);
    expect(report).not.toContain('https://db.test');
    expect(report).not.toMatch(/SUPABASE_SERVICE_KEY\s*[:=]\s*k\b/);
  });
  it('says Push.gs is missing, because Drafts.gs calls notify and pushSweep from it', () => {
    const w = new World(['Code.gs', 'Drafts.gs']);
    expect(lines(w)).toMatch(/VERDICT: PUSH.GS MISSING/);
  });
  it('reports the error when the draft step throws', () => {
    const w = new World();
    w.getDraftsFails = true;
    w.queue();
    const report = lines(w);
    expect(report).toMatch(/VERDICT: THE DRAFT STEP FAILS: .*Authorization is required/);
    expect(errors(w)).toHaveLength(0);
  });
  it('reports Supabase being unreachable', () => {
    const w = new World();
    w.failGet = () => true;
    expect(lines(w)).toMatch(/VERDICT: CANNOT READ SUPABASE/);
  });
  it('lists triggers by handler name and which functions exist', () => {
    const report = lines(new World());
    expect(report).toContain('outboxTick: yes');
    expect(report).toContain('tickDrafts: yes');
    expect(report).toContain('syncSheet: no');
    expect(report).toContain('Trigger outboxTick: yes');
  });
});
