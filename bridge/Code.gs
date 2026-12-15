/**
 * PressLoop Gmail bridge. Runs inside the owner's Google account (Apps Script).
 * - outboxTick() (Drafts.gs): makes and sends the Gmail drafts, then calls sendApprovedRows().
 * - sendApprovedRows(): sends emails the owner approved in the app, from this Gmail. sendApproved() is the old trigger name and runs outboxTick().
 * - pullInbox(): saves customer PO PDFs and vendor replies for the app to read.
 * Secrets live in Script Properties, never in this file.
 */
var PROP = PropertiesService.getScriptProperties();
var CFG = function () {
  return {
    url: PROP.getProperty('SUPABASE_URL'),
    key: PROP.getProperty('SUPABASE_SERVICE_KEY'),
    tenant: PROP.getProperty('TENANT_ID'),
    customers: (PROP.getProperty('CUSTOMER_EMAILS') || '').toLowerCase().split(',').map(function (s) { return s.trim(); }).filter(String),
    bucket: 'pressloop',
  };
};

function rest(method, path, body, extra) {
  var c = CFG();
  var res = UrlFetchApp.fetch(c.url + path, {
    method: method,
    contentType: 'application/json',
    headers: Object.assign({ apikey: c.key, Authorization: 'Bearer ' + c.key }, extra || {}),
    payload: body === undefined ? undefined : JSON.stringify(body),
    muteHttpExceptions: true,
  });
  var code = res.getResponseCode();
  if (code >= 300) throw new Error(method + ' ' + path + ' -> ' + code + ' ' + res.getContentText().slice(0, 300));
  var t = res.getContentText();
  return t ? JSON.parse(t) : null;
}

/**
 * Entry point of the old 5-minute trigger. When Drafts.gs is installed it runs the whole tick (Gmail drafts, then the
 * approved emails below) under the same lock as outboxTick, so a bridge whose trigger was never moved to outboxTick
 * still makes drafts. Without Drafts.gs it only sends the approved emails, as before.
 */
function sendApproved() {
  if (typeof outboxTick === 'function') { outboxTick(); return; }
  sendApprovedRows();
}

function sendApprovedRows() {
  var c = CFG();
  var rows = rest('get', '/rest/v1/email_outbox?status=eq.approved&tenant_id=eq.' + c.tenant + '&select=id,to_email,subject,body_html&limit=20');
  rows.forEach(function (r) {
    try {
      var plain = r.body_html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
      GmailApp.sendEmail(r.to_email, r.subject, plain, { htmlBody: r.body_html });
      var at = new Date().toISOString();
      rest('patch', '/rest/v1/email_outbox?id=eq.' + r.id + '&status=eq.approved', { status: 'sent', sent_at: at, sent_via: 'legacy' });
      rest('patch', '/rest/v1/quote_requests?tenant_id=eq.' + c.tenant + '&outbox_id=eq.' + r.id + '&sent_at=is.null', { sent_at: at });
    } catch (e) {
      rest('patch', '/rest/v1/email_outbox?id=eq.' + r.id, { status: 'failed', error: String(e).slice(0, 300) });
    }
  });
}

function trimQuoted(text) {
  var cut = text.search(/\n\s*On .{5,120}wrote:|\n\s*-{2,}\s*Original Message|\n\s*>/i);
  return (cut >= 0 ? text.slice(0, cut) : text).trim();
}

function pullInbox() {
  var c = CFG();
  var vendors = rest('get', '/rest/v1/vendors?tenant_id=eq.' + c.tenant + '&select=email');
  var vendorEmails = vendors.map(function (v) { return (v.email || '').toLowerCase(); }).filter(String);
  // Messages already saved in the last few days, so each mail is read once even if a thread gets new replies.
  var since = new Date(Date.now() - 4 * 864e5).toISOString();
  var known = {};
  rest('get', '/rest/v1/email_inbox?tenant_id=eq.' + c.tenant + '&received_at=gte.' + since + '&select=gmail_message_id&limit=2000')
    .forEach(function (r) { known[r.gmail_message_id] = true; });
  var queued = false;
  // in:anywhere includes Spam, because a first mail from a new sender often lands there. Trash is skipped.
  GmailApp.search('in:anywhere -in:trash -in:drafts newer_than:3d').forEach(function (th) {
    var matched = false;
    th.getMessages().forEach(function (m) {
      if (known[m.getId()]) return;
      var from = (m.getFrom().match(/<([^>]+)>/) || [null, m.getFrom()])[1].toLowerCase();
      var base = { tenant_id: c.tenant, gmail_message_id: m.getId(), thread_id: th.getId(), from_email: from, subject: m.getSubject(), received_at: m.getDate().toISOString() };
      var row = null;
      var isCustomer = c.customers.indexOf(from) >= 0;
      var isVendor = vendorEmails.some(function (e) { return from.indexOf(e.replace(/\+[^@]*@/, '@')) >= 0 || from === e; });
      if (isCustomer) {
        var pdfs = m.getAttachments().filter(function (a) { return /pdf/i.test(a.getContentType()); });
        var paths = pdfs.map(function (a, i) {
          var path = c.tenant + '/inbox/' + m.getId() + '-' + i + '.pdf';
          UrlFetchApp.fetch(c.url + '/storage/v1/object/' + c.bucket + '/' + path, {
            method: 'post', contentType: 'application/pdf', payload: a.getBytes(),
            headers: { apikey: c.key, Authorization: 'Bearer ' + c.key, 'x-upsert': 'true' },
          });
          return path;
        });
        row = Object.assign(base, { kind: paths.length ? 'po' : 'artwork', attachment_paths: paths, body: trimQuoted(m.getPlainBody()).slice(0, 4000) });
      } else if (isVendor) {
        row = Object.assign(base, { kind: 'vendor_reply', body: trimQuoted(m.getPlainBody()).slice(0, 8000) });
      }
      if (row) {
        rest('post', '/rest/v1/email_inbox', row, { Prefer: 'resolution=ignore-duplicates' });
        matched = true;
        if (row.kind === 'po') queued = notify('new_po', 'New PO received', row.subject || 'A customer PO arrived', '/#inbox', 'po:' + m.getId()) || queued;
        else if (row.kind === 'vendor_reply') queued = notify('vendor_reply', 'Vendor replied', from + ': ' + (row.subject || ''), '/#inbox', 'reply:' + m.getId()) || queued;
      }
    });
    // A real customer or vendor mail found in Spam is rescued to the Inbox so it is not missed there either.
    if (matched && th.isInSpam()) th.moveToInbox();
  });
  if (queued) pushSweep();
}

/** Run once from the editor: sets 5-minute triggers. */
function install() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('outboxTick').timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger('pullInbox').timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger('syncSheet').timeBased().everyMinutes(10).create();
  ScriptApp.newTrigger('autoReminders').timeBased().everyHours(1).create();
}
