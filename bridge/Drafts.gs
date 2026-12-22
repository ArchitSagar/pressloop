/**
 * Gmail drafts for outgoing emails (design: docs/design/pwa-push-drafts.md, part B1).
 *
 * The app writes email_outbox rows with delivery_mode 'gmail_draft'. outboxTick() makes the real Gmail draft,
 * sends THAT draft when the owner taps Send in the app, and notices when the owner sent it from Gmail instead.
 * One run takes a script lock, so two runs never overlap. Every write names the status it expects, so a row the
 * app changed in the meantime is skipped and picked up on the next run. Running it again changes nothing.
 *
 * nextOutboxStatus, matchSent, normSubject and massChangeGuard repeat packages/core/src/outbox.ts. Both are
 * tested against packages/core/test/vectors/outbox.json. Keep them in step.
 *
 * Needs Code.gs (CFG, rest, sendApprovedRows) and Push.gs (notify, pushSweep).
 *
 * Failures are loud: every run writes a 'bridge_heartbeat' audit row (one row, updated in place), and a failure writes
 * a 'bridge.error' audit row with the message. The app reads both. Run bridgeCheck() from the editor to see the verdict.
 */
var BRIDGE_VERSION = 'drafts-2026-12-22.2';
var REQUIRED_PROPS = ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'TENANT_ID'];
var DRAFT_OPEN = 'draft_requested,gmail_draft,send_requested';
var DRAFT_MAX_ATTEMPTS = 5;
var DRAFT_MAX_CREATES = 20;
var DRAFT_MAX_SENDS = 20;
var DRAFT_GUARD_MAX_TRACKED = 5;
var DRAFT_UNCONFIRMED_AFTER_MS = 30 * 60 * 1000;

// ---- rules shared with the app ----

function nextOutboxStatus(from, ev) {
  if (from === null || from === undefined) return ev === 'confirm' ? 'draft_requested' : null;
  var open = ['draft_requested', 'gmail_draft', 'send_requested', 'draft_missing'];
  if (open.indexOf(from) < 0) return null;
  switch (ev) {
    case 'created': return from === 'draft_requested' ? 'gmail_draft' : null;
    case 'send': return from === 'gmail_draft' ? 'send_requested' : null;
    case 'undo': return from === 'send_requested' ? 'gmail_draft' : null;
    case 'sent_bridge': return from === 'send_requested' ? 'sent' : null;
    case 'sent_detected': return from === 'gmail_draft' || from === 'send_requested' ? 'sent' : null;
    case 'missing': return from === 'gmail_draft' || from === 'send_requested' ? 'draft_missing' : null;
    case 'mark_sent': return from === 'gmail_draft' || from === 'send_requested' || from === 'draft_missing' ? 'sent' : null;
    case 'recreate': return from === 'draft_missing' ? 'draft_requested' : null;
    case 'cancel': return from === 'draft_requested' || from === 'gmail_draft' || from === 'draft_missing' ? 'cancelled' : null;
    case 'fail': return 'failed';
    default: return null;
  }
}

function normSubject(s) {
  var out = String(s).replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
  for (;;) {
    var next = out.replace(/^(re|fwd?|aw)\s*:\s*/i, '');
    if (next === out) break;
    out = next;
  }
  return out.toLowerCase();
}

/** row: {threadId, to, subject, createdMs}; candidates: [{threadId, to, subject, dateMs}] */
function matchSent(row, candidates) {
  var wanted = normSubject(row.subject);
  var address = String(row.to).replace(/^\s+|\s+$/g, '').toLowerCase();
  var hits = candidates.filter(function (c) {
    return c.dateMs >= row.createdMs && String(c.to).toLowerCase().indexOf(address) >= 0 &&
      ((row.threadId !== null && row.threadId !== undefined && c.threadId === row.threadId) || normSubject(c.subject) === wanted);
  });
  if (hits.length === 1) return { kind: 'one', at: hits[0].dateMs };
  return hits.length === 0 ? { kind: 'none' } : { kind: 'ambiguous', n: hits.length };
}

function massChangeGuard(tracked, missing) {
  return tracked > DRAFT_GUARD_MAX_TRACKED && missing / tracked > 0.5;
}

// ---- helpers ----

function sha256Hex(text) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

/** Hash of what Gmail holds, read back from Gmail, because Gmail rewrites the HTML it is given. */
function draftHash(msg) {
  return sha256Hex(String(msg.getTo()).replace(/^\s+|\s+$/g, '').toLowerCase() + '|' + msg.getSubject() + '|' + msg.getBody());
}

/** Plain-text twin of an HTML mail. Links are kept as "text: address" so the buttons still work in a plain reader. */
function htmlToPlain(html) {
  return String(html)
    .replace(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, function (_, href, text) { return text.replace(/<[^>]+>/g, '') + ': ' + href.replace(/&amp;/g, '&'); })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|tr|div|h\d)>/gi, '\n')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&middot;/g, '-').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n');
}

/** One plain address and nothing else: no list, no display name, no search words, no line breaks. */
function isPlainAddress(value) {
  var s = String(value === null || value === undefined ? '' : value);
  return s.length <= 254 && /^[A-Za-z0-9._%+\-']+@[A-Za-z0-9\-]+(\.[A-Za-z0-9\-]+)+$/.test(s);
}

/** The first plain address inside a header value such as 'Name <a@b.com>', or null. Used to build a Gmail search. */
function bareAddress(value) {
  var m = /[A-Za-z0-9._%+\-']+@[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)+/.exec(String(value === null || value === undefined ? '' : value));
  return m ? m[0] : null;
}

function audit(action, outboxId, detail) {
  rest('post', '/rest/v1/audit_log', { tenant_id: CFG().tenant, actor: null, action: action, entity: 'email_outbox', entity_id: outboxId, detail: detail || {} });
}

/** Changes a row only if it is still in the state the run saw. Returns the new row, or null when the app moved it first. */
function patchOutbox(id, where, patch) {
  var rows = rest('patch', '/rest/v1/email_outbox?id=eq.' + id + '&tenant_id=eq.' + CFG().tenant + (where ? '&' + where : ''), patch, { Prefer: 'return=representation' });
  return rows && rows.length ? rows[0] : null;
}

function markQuoteSent(outboxId, whenIso) {
  rest('patch', '/rest/v1/quote_requests?tenant_id=eq.' + CFG().tenant + '&outbox_id=eq.' + outboxId + '&sent_at=is.null', { sent_at: whenIso });
}

function hourKey() {
  return Utilities.formatDate(new Date(), 'UTC', "yyyyMMddHH");
}

/**
 * Gmail search wants epoch seconds, because a plain date would be read in the account's own time zone.
 * Replies to the vendor are not candidates: their To is us, so the recipient test in matchSent drops them.
 */
function sentCandidates(row) {
  var address = bareAddress(row.to_email);
  if (!address) throw new Error('The recipient is not a plain email address');
  var after = Math.floor(Date.parse(row.created_at) / 1000);
  var out = [];
  GmailApp.search('in:sent to:' + address + ' after:' + after).forEach(function (thread) {
    thread.getMessages().forEach(function (m) {
      out.push({ threadId: thread.getId(), to: m.getTo(), subject: m.getSubject(), dateMs: m.getDate().getTime() });
    });
  });
  return matchSent({ threadId: row.gmail_thread_id || null, to: address, subject: row.subject, createdMs: Date.parse(row.created_at) }, out);
}

function recordFailure(row, e) {
  var attempts = (row.attempts || 0) + 1;
  var failed = attempts >= DRAFT_MAX_ATTEMPTS;
  var done = patchOutbox(row.id, 'status=eq.' + row.status, { attempts: attempts, error: String(e).slice(0, 300), status: failed ? 'failed' : row.status });
  if (done && failed) {
    audit('outbox.failed', row.id, { error: String(e).slice(0, 200) });
    return notify('draft_attention', 'Gmail draft failed', 'A draft to ' + row.to_email + ' could not be made after 5 tries.', '/#today', 'failed:' + row.id);
  }
  return false;
}

// ---- one pass over the queue ----

/** Creates the draft, or adopts one a crashed earlier run already made. Returns true when a notification was queued. */
function createOrAdopt(row, taken, map) {
  if (!isPlainAddress(row.to_email)) {
    var refused = patchOutbox(row.id, 'status=eq.draft_requested', { status: 'failed', error: 'The recipient is not a single plain email address.' });
    if (refused) audit('outbox.failed', row.id, { error: 'bad recipient' });
    return false;
  }
  var draft = null;
  if (row.claimed_at) {
    var candidates = Object.keys(map).filter(function (id) { return !taken[id]; }).filter(function (id) {
      var m = map[id].getMessage();
      return String(m.getTo()).toLowerCase().indexOf(String(row.to_email).toLowerCase()) >= 0 &&
        normSubject(m.getSubject()) === normSubject(row.subject) && m.getDate().getTime() >= Date.parse(row.created_at) - 60000;
    });
    if (candidates.length > 1) throw new Error('More than one Gmail draft matches this email');
    if (candidates.length === 1) draft = map[candidates[0]];
  } else if (!patchOutbox(row.id, 'status=eq.draft_requested&app_rev=eq.' + row.app_rev, { claimed_at: new Date().toISOString() })) {
    return false;
  }
  if (!draft) draft = GmailApp.createDraft(row.to_email, row.subject, htmlToPlain(row.body_html), { htmlBody: row.body_html });
  var msg = draft.getMessage();
  var done = patchOutbox(row.id, 'status=eq.draft_requested', {
    status: 'gmail_draft', gmail_draft_id: draft.getId(), gmail_thread_id: msg.getThread().getId(), gmail_message_id: msg.getId(),
    gmail_hash: draftHash(msg), synced_rev: row.app_rev, gmail_synced_at: new Date().toISOString(), error: null,
  });
  if (!done) { draft.deleteDraft(); return false; }
  taken[draft.getId()] = true;
  audit('outbox.draft_created', row.id, { draft: draft.getId() });
  return false;
}

function detectSentOrMissing(row) {
  var found = sentCandidates(row);
  if (found.kind === 'one') {
    var at = new Date(found.at).toISOString();
    var done = patchOutbox(row.id, 'status=in.(gmail_draft,send_requested)', { status: 'sent', sent_via: 'gmail_detected', sent_at: at, error: null });
    if (done) { markQuoteSent(row.id, at); audit('outbox.sent_detected', row.id, {}); }
    return false;
  }
  var gone = patchOutbox(row.id, 'status=in.(gmail_draft,send_requested)', { status: 'draft_missing' });
  if (!gone) return false;
  audit('outbox.draft_missing', row.id, { matches: found.kind === 'none' ? 0 : found.n });
  return notify('draft_attention', 'Gmail draft needs a look', 'The draft to ' + row.to_email + ' is gone from Gmail and was not found in Sent.', '/#today', 'missing:' + row.id);
}

/** Pulls a Gmail-side edit, or pushes an app-side edit. Returns {queued, ready}: ready means Gmail and the app agree. */
function syncContent(row, draft) {
  var msg = draft.getMessage();
  var hash = draftHash(msg);
  var appEdited = row.app_rev > row.synced_rev;
  if (hash !== row.gmail_hash) {
    var gmailCopy = { to_email: String(msg.getTo()), subject: msg.getSubject(), body_html: msg.getBody() };
    if (!appEdited) {
      var pulled = patchOutbox(row.id, 'status=eq.' + row.status + '&app_rev=eq.' + row.app_rev, Object.assign({ gmail_hash: hash, gmail_message_id: msg.getId(), gmail_synced_at: new Date().toISOString() }, gmailCopy));
      if (pulled) audit('outbox.gmail_edit_pulled', row.id, {});
      return { queued: false, ready: false };
    }
    var mine = { to: row.to_email, subject: row.subject, body_html: row.body_html, at: new Date().toISOString() };
    var clash = patchOutbox(row.id, 'status=eq.' + row.status + '&app_rev=eq.' + row.app_rev,
      Object.assign({ gmail_hash: hash, gmail_message_id: msg.getId(), synced_rev: row.app_rev, conflict: mine, status: 'gmail_draft', gmail_synced_at: new Date().toISOString() }, gmailCopy));
    if (!clash) return { queued: false, ready: false };
    audit('outbox.conflict', row.id, {});
    return { queued: notify('draft_attention', 'Gmail draft edited in two places', 'The draft to ' + row.to_email + ' was changed in Gmail and in the app. Open it and choose a version.', '/#today', 'conflict:' + row.id + ':' + row.app_rev), ready: false };
  }
  if (appEdited) {
    draft.update(row.to_email, row.subject, htmlToPlain(row.body_html), { htmlBody: row.body_html });
    var fresh = draft.getMessage();
    var pushed = patchOutbox(row.id, 'status=eq.' + row.status + '&app_rev=eq.' + row.app_rev, { gmail_hash: draftHash(fresh), gmail_message_id: fresh.getId(), synced_rev: row.app_rev, gmail_synced_at: new Date().toISOString() });
    if (pushed) audit('outbox.app_edit_pushed', row.id, {});
    return { queued: false, ready: false };
  }
  return { queued: false, ready: true };
}

function sendDraft(row, draft) {
  var message = draft.send();
  var at = new Date().toISOString();
  var done = patchOutbox(row.id, 'status=eq.send_requested', { status: 'sent', sent_via: 'bridge', sent_at: at, gmail_message_id: message.getId(), error: null });
  if (done) { markQuoteSent(row.id, at); audit('outbox.sent', row.id, {}); }
}

function checkUnconfirmed(map) {
  var c = CFG();
  var since = new Date(Date.now() - 2 * 864e5).toISOString();
  var rows = rest('get', '/rest/v1/email_outbox?tenant_id=eq.' + c.tenant + '&delivery_mode=eq.gmail_draft&status=eq.sent&sent_via=eq.gmail_manual&gmail_draft_id=not.is.null&sent_at=gte.' + since + '&select=id,to_email,gmail_draft_id,sent_at&limit=50');
  var queued = false;
  rows.forEach(function (r) {
    if (!map[r.gmail_draft_id] || Date.now() - Date.parse(r.sent_at) < DRAFT_UNCONFIRMED_AFTER_MS) return;
    if (notify('draft_attention', 'Marked sent but still a draft', 'The draft to ' + r.to_email + ' is still in Gmail drafts. Was it really sent?', '/#today', 'unconfirmed:' + r.id)) {
      audit('outbox.unconfirmed', r.id, {});
      queued = true;
    }
  });
  return queued;
}

/** Throws with the name of every Script Property the bridge cannot run without, so a typo is not a silent empty run. */
function needConfig() {
  var missing = REQUIRED_PROPS.filter(function (name) { return !PROP.getProperty(name); });
  if (missing.length) throw new Error('Script Property not set: ' + missing.join(', '));
}

function tickDrafts() {
  needConfig();
  var c = CFG();
  var base = '/rest/v1/email_outbox?tenant_id=eq.' + c.tenant + '&delivery_mode=eq.gmail_draft';
  var tail = '&select=*&order=created_at.asc&limit=50';
  var rows = rest('get', base + '&status=in.(' + DRAFT_OPEN + ')' + tail);
  var cancelled = rest('get', base + '&status=eq.cancelled&gmail_draft_id=not.is.null' + tail);
  var map = {};
  GmailApp.getDrafts().forEach(function (d) { map[d.getId()] = d; });
  var queued = false;

  var tracked = rows.filter(function (r) { return r.gmail_draft_id && (r.status === 'gmail_draft' || r.status === 'send_requested'); });
  var missing = tracked.filter(function (r) { return !map[r.gmail_draft_id]; }).length;
  if (massChangeGuard(tracked.length, missing)) {
    if (notify('draft_attention', 'Gmail drafts look missing', missing + ' of ' + tracked.length + ' drafts are gone. Nothing was changed. Check Gmail.', '/#today', 'guard:' + hourKey())) {
      audit('outbox.guard', null, { tracked: tracked.length, missing: missing });
      queued = true;
    }
    return queued;
  }

  cancelled.forEach(function (r) {
    try {
      if (map[r.gmail_draft_id]) map[r.gmail_draft_id].deleteDraft();
      patchOutbox(r.id, 'status=eq.cancelled', { gmail_draft_id: null, gmail_hash: null });
    } catch (e) { console.warn('cancel ' + r.id + ': ' + e); }
  });

  var taken = {};
  rows.forEach(function (r) { if (r.gmail_draft_id) taken[r.gmail_draft_id] = true; });
  var creates = 0;
  var sends = 0;
  rows.forEach(function (row) {
    try {
      if (row.status === 'draft_requested') {
        if (creates >= DRAFT_MAX_CREATES) return;
        creates++;
        queued = createOrAdopt(row, taken, map) || queued;
        return;
      }
      var draft = map[row.gmail_draft_id];
      if (!draft) { queued = detectSentOrMissing(row) || queued; return; }
      var sync = syncContent(row, draft);
      queued = sync.queued || queued;
      if (row.status === 'send_requested' && sync.ready && !row.conflict && sends < DRAFT_MAX_SENDS) { sends++; sendDraft(row, draft); }
    } catch (e) {
      queued = recordFailure(row, e) || queued;
    }
  });
  return checkUnconfirmed(map) || queued;
}

/** Updates the tenant's single audit row for this action, or creates it. A repeating failure stays one row. */
function upsertBridgeAudit(action, detail) {
  var c = CFG();
  var at = new Date().toISOString();
  var rows = rest('patch', '/rest/v1/audit_log?tenant_id=eq.' + c.tenant + '&entity=eq.bridge&action=eq.' + action, { at: at, detail: detail }, { Prefer: 'return=representation' });
  if (!rows || !rows.length) rest('post', '/rest/v1/audit_log', { tenant_id: c.tenant, actor: null, action: action, entity: 'bridge', entity_id: null, detail: detail, at: at });
}

/** Never throws: a failure to report must not hide the failure being reported. */
function recordBridgeError(where, e) {
  try { upsertBridgeAudit('bridge.error', { where: where, message: String(e && e.message ? e.message : e).slice(0, 300), version: BRIDGE_VERSION }); }
  catch (inner) { console.error('bridge.error not saved: ' + inner); }
}

function recordHeartbeat(problem) {
  try { upsertBridgeAudit('bridge_heartbeat', { version: BRIDGE_VERSION, attachments: typeof outboxAttachments === 'function', ok: !problem, error: problem ? String(problem).slice(0, 300) : null }); }
  catch (e) { console.error('heartbeat not saved: ' + e); }
}

/**
 * The 5-minute trigger. Runs the draft step, then the older approved-email step, and reports how it went.
 * A failure of either is saved for the app, and thrown at the end so Apps Script also emails its failure summary.
 */
function outboxTick() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(0)) { console.log('outboxTick: another run is in progress'); return; }
  var queued = false;
  var problem = null;
  try {
    try { queued = tickDrafts(); } catch (e) { problem = 'tickDrafts: ' + e; console.error(problem); recordBridgeError('tickDrafts', e); }
    try { sendApprovedRows(); } catch (e) { problem = problem || 'sendApproved: ' + e; console.error('sendApproved: ' + e); recordBridgeError('sendApproved', e); }
    recordHeartbeat(problem);
  } finally {
    lock.releaseLock();
  }
  if (queued) pushSweep();
  if (problem) throw new Error(problem);
}

// ---- owner check ----

/** The plain-language answer for bridgeCheck, worst problem first. facts is built by bridgeCheck. */
function bridgeVerdict(f) {
  if (f.missingProps.length) return 'SETTINGS MISSING: ' + f.missingProps.join(', ') + '. Add them in Project Settings, Script Properties.';
  if (!f.has.pushSweep || !f.has.notify) return 'PUSH.GS MISSING: paste Push.gs from the bridge folder into this project and save. Drafts.gs needs it.';
  if (f.supabaseError) return 'CANNOT READ SUPABASE: ' + f.supabaseError + ' Check SUPABASE_URL and SUPABASE_SERVICE_KEY.';
  if (f.tickError) return 'THE DRAFT STEP FAILS: ' + f.tickError;
  if (!f.triggers.outboxTick) return 'TRIGGER MISSING: run install() once' + (f.triggers.sendApproved ? ' (the old sendApproved trigger is covering for now)' : ', nothing runs the bridge on a timer') + '.';
  if (f.waitingAfter > 0) return 'STILL WAITING: ' + f.waitingAfter + ' draft request(s) were not made. Look at the Execution log and at bridge.error in the audit log.';
  return 'OK: the bridge runs every 5 minutes and the draft step works.';
}

/** Run from the Apps Script editor. Prints what is wrong in plain words and returns the same text. */
function bridgeCheck() {
  var out = [];
  var say = function (line) { out.push(line); console.log(line); };
  var has = {
    outboxTick: typeof outboxTick === 'function', tickDrafts: typeof tickDrafts === 'function',
    pushSweep: typeof pushSweep === 'function', notify: typeof notify === 'function', syncSheet: typeof syncSheet === 'function',
    pullInbox: typeof pullInbox === 'function', sendApproved: typeof sendApproved === 'function',
  };
  say('Bridge version in this project: ' + BRIDGE_VERSION);
  Object.keys(has).forEach(function (name) { say('Function ' + name + ': ' + (has[name] ? 'yes' : 'no')); });

  var handlers = ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); });
  var triggers = {
    outboxTick: handlers.indexOf('outboxTick') >= 0, sendApproved: handlers.indexOf('sendApproved') >= 0,
    pullInbox: handlers.indexOf('pullInbox') >= 0, syncSheet: handlers.indexOf('syncSheet') >= 0,
  };
  say('Triggers in this project: ' + (handlers.length ? handlers.join(', ') : 'none'));
  Object.keys(triggers).forEach(function (name) { say('Trigger ' + name + ': ' + (triggers[name] ? 'yes' : 'no')); });

  var wanted = REQUIRED_PROPS.concat(['PUSH_HOOK_SECRET', 'CUSTOMER_EMAILS', 'PROGRESS_SHEET_ID']);
  var missingProps = [];
  wanted.forEach(function (name) {
    var set = !!PROP.getProperty(name);
    say('Script Property ' + name + ': ' + (set ? 'set' : 'NOT SET'));
    if (!set && REQUIRED_PROPS.indexOf(name) >= 0) missingProps.push(name);
  });

  var facts = { has: has, triggers: triggers, missingProps: missingProps, supabaseError: null, tickError: null, waitingBefore: 0, waitingAfter: 0 };
  var waiting = function () {
    var c = CFG();
    return rest('get', '/rest/v1/email_outbox?tenant_id=eq.' + c.tenant + '&delivery_mode=eq.gmail_draft&status=eq.draft_requested&select=id').length;
  };
  if (!missingProps.length) {
    try { facts.waitingBefore = waiting(); } catch (e) { facts.supabaseError = String(e).slice(0, 200); }
    say('Waiting for the bridge before: ' + (facts.supabaseError ? 'unknown' : facts.waitingBefore));
    if (!facts.supabaseError) {
      var lock = LockService.getScriptLock();
      if (!lock.tryLock(30000)) { facts.tickError = 'another run held the lock for 30 seconds. Try again.'; }
      else {
        try { tickDrafts(); say('Ran the draft step once: no error.'); }
        catch (e) { facts.tickError = String(e).slice(0, 300); say('Ran the draft step once: ERROR ' + facts.tickError); }
        finally { lock.releaseLock(); }
      }
      try { facts.waitingAfter = waiting(); } catch (e) { facts.supabaseError = String(e).slice(0, 200); }
      say('Waiting for the bridge after: ' + facts.waitingAfter);
    }
  }
  var verdict = 'VERDICT: ' + bridgeVerdict(facts);
  say(verdict);
  return out.join('\n');
}

