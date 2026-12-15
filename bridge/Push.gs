/**
 * Push notifications from the bridge. Code.gs, SheetSync.gs and AutoReminders.gs call notify() when something
 * worth a buzz happens, then pushSweep() once at the end of the run. Nothing here sends a push itself:
 * notify() queues a row in `notifications` and pushSweep() asks the push-dispatch Edge Function to send the queue.
 *
 * Script Properties used: SUPABASE_URL, SUPABASE_SERVICE_KEY, TENANT_ID (as in Code.gs) and PUSH_HOOK_SECRET (32 bytes or more).
 * The service key goes only to Supabase's REST API (through rest() in Code.gs). The push-dispatch call carries just the hook secret.
 *
 * Types and their meaning (keep in step with NOTIFY_TYPES in packages/core/src/push.ts):
 *   new_po           a customer PO arrived
 *   vendor_reply     a vendor replied with quote rates
 *   vendor_step      a vendor ticked a production step
 *   delay            an item became late
 *   reminder_ready   an automatic reminder waits for approval
 *   draft_attention  a Gmail draft needs a look
 *
 * dedupeKey makes a call safe to repeat: the same key for the same business is stored once, so a re-run of
 * pullInbox or syncSheet never buzzes twice. Use a key built from the thing that happened, for example
 * 'po:' + gmailMessageId or 'delay:' + deliveryChangeId.
 */
var PUSH_TYPES = ['new_po', 'vendor_reply', 'vendor_step', 'delay', 'reminder_ready', 'draft_attention'];

/**
 * A path on the app's own site and nothing else. Apps Script has no URL class, so this is the same allow-list as the
 * database check on notifications.url: no scheme, no "//", no backslash, no whitespace or control characters.
 */
function isSafeAppPath(url) {
  var s = String(url === null || url === undefined ? '' : url);
  return s.length <= 200 && /^\/[A-Za-z0-9#?=&_.\/-]*$/.test(s) && !/^\/\//.test(s);
}

/** Queues one notification. Returns true when a new row was stored, false when the key was already used. */
function notify(type, title, body, url, dedupeKey) {
  if (PUSH_TYPES.indexOf(type) < 0) throw new Error('notify: unknown type ' + type);
  if (!dedupeKey) throw new Error('notify: dedupeKey is required');
  if (!isSafeAppPath(url)) url = '/#today';
  var c = CFG();
  var stored = rest('post', '/rest/v1/notifications?on_conflict=tenant_id,dedupe_key', [{
    tenant_id: c.tenant,
    kind: type,
    dedupe_key: String(dedupeKey),
    title: String(title).slice(0, 80),
    body: String(body).slice(0, 240),
    url: String(url),
  }], { Prefer: 'resolution=ignore-duplicates,return=representation' });
  return !!(stored && stored.length);
}

/** Asks push-dispatch to send what is queued. Safe to call any time and any number of times. */
function pushSweep() {
  var secret = PropertiesService.getScriptProperties().getProperty('PUSH_HOOK_SECRET');
  if (!secret) return null;
  var c = CFG();
  var res = UrlFetchApp.fetch(c.url + '/functions/v1/push-dispatch', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-push-secret': secret },
    payload: JSON.stringify({ limit: 20 }),
    muteHttpExceptions: true,
  });
  var code = res.getResponseCode();
  if (code >= 300) {
    console.warn('pushSweep -> ' + code + ' ' + res.getContentText().slice(0, 200));
    return null;
  }
  return JSON.parse(res.getContentText());
}

/** Run once from the editor. Adds an hourly retry sweep and does nothing if it already exists. */
function installPushTrigger() {
  var exists = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'pushSweep'; });
  if (!exists) ScriptApp.newTrigger('pushSweep').timeBased().everyHours(1).create();
}

/** Run from the editor to check the whole chain without touching real data. */
function pushSelfTest() {
  var key = 'selftest:' + Utilities.formatDate(new Date(), 'UTC', "yyyyMMdd'T'HHmm");
  notify('draft_attention', 'PressLoop bridge test', 'The bridge can queue notifications.', '/#today', key);
  console.log(JSON.stringify(pushSweep()));
}
