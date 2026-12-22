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

/**
 * The files of an outgoing email, read from the private bucket. Only this business's outgoing folder is allowed.
 * A file that cannot be read stops the email, so a purchase order never leaves without its PDF.
 */
function outboxAttachments(row) {
  var c = CFG();
  return (row.attachment_paths || []).map(function (path) {
    var parts = String(path).split('/');
    if (parts.length !== 4 || parts[0] !== c.tenant || parts[1] !== 'outgoing' || parts.some(function (p) { return !p || p === '.' || p === '..'; })) throw new Error('Attachment path not allowed');
    var res = UrlFetchApp.fetch(c.url + '/storage/v1/object/' + c.bucket + '/' + parts.map(encodeURIComponent).join('/'), {
      method: 'get', headers: { apikey: c.key, Authorization: 'Bearer ' + c.key }, muteHttpExceptions: true,
    });
    if (res.getResponseCode() !== 200) throw new Error('Attachment could not be read (' + res.getResponseCode() + ')');
    return res.getBlob().setContentType('application/pdf').setName(parts[3]);
  });
}

/** The mail this email answers, so it stays in the same Gmail thread. Null when it is gone, or when an answer would go to another address than the one the owner saw. */
function messageToAnswer(row) {
  if (!row.reply_to_message_id) return null;
  try {
    var m = GmailApp.getMessageById(row.reply_to_message_id);
    var to = m ? addressesOf(m.getReplyTo() || m.getFrom()) : [];
    return to.length === 1 && to[0] === String(row.to_email).toLowerCase() ? m : null;
  } catch (e) { return null; }
}

function sendApprovedRows() {
  var c = CFG();
  var rows = rest('get', '/rest/v1/email_outbox?status=eq.approved&tenant_id=eq.' + c.tenant + '&select=id,to_email,cc_emails,reply_to_message_id,subject,body_html,attachment_paths&limit=20');
  var problem = null;
  rows.forEach(function (r) {
    // An email that already went out is only recorded again, never sent again.
    var key = 'SENT_' + r.id, at = PROP.getProperty(key);
    if (!at) {
      try {
        var plain = r.body_html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
        var files = outboxAttachments(r);
        var opts = { htmlBody: r.body_html };
        if (files.length) opts.attachments = files;
        if (r.cc_emails) opts.cc = r.cc_emails;
        var original = messageToAnswer(r);
        if (original) original.reply(plain, opts); else GmailApp.sendEmail(r.to_email, r.subject, plain, opts);
      } catch (e) {
        rest('patch', '/rest/v1/email_outbox?id=eq.' + r.id, { status: 'failed', error: String(e).slice(0, 300) });
        return;
      }
      at = new Date().toISOString();
      PROP.setProperty(key, at);
    }
    try {
      rest('patch', '/rest/v1/quote_requests?tenant_id=eq.' + c.tenant + '&outbox_id=eq.' + r.id + '&sent_at=is.null', { sent_at: at });
      rest('patch', '/rest/v1/email_outbox?id=eq.' + r.id + '&status=eq.approved', { status: 'sent', sent_at: at, sent_via: 'legacy' });
      PROP.deleteProperty(key);
    } catch (e) { problem = e; }
  });
  if (problem) throw problem;
}

function trimQuoted(text) {
  var cut = text.search(/\n\s*On .{5,120}wrote:|\n\s*-{2,}\s*Original Message|\n\s*>/i);
  return (cut >= 0 ? text.slice(0, cut) : text).trim();
}

/** Some mail programs send a PDF as a plain file, so the name counts too. */
function isPdf(a) { return /pdf/i.test(a.getContentType() || '') || /\.pdf$/i.test(a.getName() || ''); }

/** The real address of a From or To entry: the last <...>, because the name in front of it can hold a fake one. '' when there is none. */
function addressOf(entry) {
  var m = /<([^<>]*)>\s*$/.exec(entry || '');
  var x = (m ? m[1] : entry || '').trim().toLowerCase();
  return /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:".]+$/.test(x) ? x : '';
}

/** All addresses of a To or Cc line. A comma inside a quoted name does not split it. */
function addressesOf(line) {
  return ((line || '').match(/(?:"(?:\\.|[^"\\])*"|[^,"])+/g) || []).map(addressOf).filter(String);
}

/** True when the address is on the list. An entry such as "@company.com" allows everyone at that company. */
function isSender(list, from) {
  return list.some(function (s) { return s.charAt(0) === '@' ? from.slice(-s.length) === s : from === s; });
}

function withoutTag(address) { return address.replace(/\+[^@]*@/, '@'); }

/** True when one of the texts holds a PO number that starts with one of the prefixes. "ABCD 260001" and "ABCD-260001" count too. */
function hasPoNumber(texts, prefixes) {
  if (!prefixes.length) return false;
  var re = new RegExp('(^|[^A-Z0-9])(' + prefixes.join('|') + ')[ _-]?\\d{4,10}(?!\\d)');
  return texts.some(function (t) { return re.test(String(t || '').toUpperCase()); });
}

/** The owner's own addresses. The main one is read from a sent mail once and kept, because asking Google for it needs one more permission. */
function ownAddresses() {
  var own = [], main = PROP.getProperty('OWNER_EMAIL');
  try { own = GmailApp.getAliases().map(function (x) { return x.toLowerCase(); }); } catch (e) { console.warn('aliases not read: ' + e); }
  if (!main) {
    GmailApp.search('in:sent from:me', 0, 20).some(function (th) {
      var froms = {};
      th.getMessages().forEach(function (m) { froms[addressOf(m.getFrom())] = true; });
      var list = Object.keys(froms);
      if (list.length !== 1 || !list[0]) return false;
      main = list[0];
      PROP.setProperty('OWNER_EMAIL', main);
      return true;
    });
  }
  return main ? own.concat(main) : own;
}

/**
 * Who sends customer POs and how PO numbers start, from Settings in the app. CUSTOMER_EMAILS is only the starting list: it is copied
 * into Settings once, and from then on Settings alone decides, so adding or removing an address needs no script change.
 */
function poRules() {
  var c = CFG();
  var found = (rest('get', '/rest/v1/tenant_settings?tenant_id=eq.' + c.tenant + '&select=settings,updated_at') || [])[0];
  var settings = (found && found.settings) || {}, customer = settings.customer || {};
  var senders = (Array.isArray(customer.senders) ? customer.senders : customer.email ? [customer.email] : []).map(function (s) { return String(s).toLowerCase(); });
  if (c.customers.length && !PROP.getProperty('CUSTOMERS_COPIED')) {
    senders = senders.concat(c.customers).filter(function (s, i, all) { return all.indexOf(s) === i; });
    var next = Object.assign({}, settings, { customer: Object.assign({}, customer, { senders: senders }) });
    // Only when nobody saved the settings in between. Otherwise the next run copies the list.
    var saved = found
      ? rest('patch', '/rest/v1/tenant_settings?tenant_id=eq.' + c.tenant + '&updated_at=eq.' + encodeURIComponent(found.updated_at), { settings: next }, { Prefer: 'return=representation' })
      : rest('post', '/rest/v1/tenant_settings?on_conflict=tenant_id', { tenant_id: c.tenant, settings: next }, { Prefer: 'resolution=ignore-duplicates,return=representation' });
    if (saved && saved.length) PROP.setProperty('CUSTOMERS_COPIED', 'yes');
  }
  var numbers = rest('get', '/rest/v1/purchase_orders?tenant_id=eq.' + c.tenant + '&select=po_number&order=created_at.desc&limit=200') || [];
  var prefixes = (customer.poPrefixes || []).concat(numbers.map(function (r) { return (/^([A-Z]{2,8})\d{4,}$/.exec(String(r.po_number).toUpperCase()) || [])[1]; }));
  return {
    senders: senders,
    prefixes: prefixes.filter(function (p, i, all) { return /^[A-Z]{2,8}$/.test(p || '') && all.indexOf(p) === i; }),
  };
}

/** Bigger files are not copied. The mail still comes in, and the app says that its PDF could not be read. */
var MAX_PDF_BYTES = 15 * 1024 * 1024;

function savePdf(c, m, a, i) {
  var path = c.tenant + '/inbox/' + m.getId() + '-' + i + '.pdf';
  if (a.getSize() > MAX_PDF_BYTES) return path;
  UrlFetchApp.fetch(c.url + '/storage/v1/object/' + c.bucket + '/' + path, {
    method: 'post', contentType: 'application/pdf', payload: a.getBytes(),
    headers: { apikey: c.key, Authorization: 'Bearer ' + c.key, 'x-upsert': 'true' },
  });
  return path;
}

/**
 * Saves mails that may hold a customer PO, and vendor replies. The app reads the PDFs and decides what each mail is.
 * A known sender comes in as 'po' (or 'artwork' without a PDF and PO number). A new sender with a PDF and a PO number is held as
 * 'unknown' until the owner says who it is. Everything else is left in Gmail and not copied.
 * One mail that fails does not stop the others: it is tried again on the next run and reported.
 */
function pullInbox() {
  var c = CFG();
  var vendors = rest('get', '/rest/v1/vendors?tenant_id=eq.' + c.tenant + '&select=email');
  var vendorEmails = vendors.map(function (v) { return withoutTag((v.email || '').trim().toLowerCase()); }).filter(String);
  // Messages already saved in the last few days, so each mail is read once even if a thread gets new replies.
  var since = new Date(Date.now() - 4 * 864e5);
  var known = {};
  rest('get', '/rest/v1/email_inbox?tenant_id=eq.' + c.tenant + '&received_at=gte.' + since.toISOString() + '&select=gmail_message_id&limit=2000')
    .forEach(function (r) { known[r.gmail_message_id] = true; });
  var rules = poRules(), own = ownAddresses();
  // Mails from strangers whose attachments were looked at and held no PO number. Forgotten when the rules change. Reading them again on every run would use up Gmail's daily limit.
  var rulesKey = [rules.senders, vendorEmails, rules.prefixes].join('|').slice(0, 2000);
  var seen = {};
  try { seen = JSON.parse(PROP.getProperty('INBOX_SEEN') || '{}'); } catch (e) { console.warn('INBOX_SEEN not read: ' + e); }
  var skip = seen.rules === rulesKey ? seen.ids : [], before = skip.length;
  var withPdf = {};
  if (rules.prefixes.length) GmailApp.search('in:anywhere -in:trash -in:drafts newer_than:3d filename:pdf').forEach(function (th) { withPdf[th.getId()] = true; });
  var queued = false, problem = null;

  /** Saves one mail when it matters. Returns true when it is a customer or vendor mail that is safe to take out of Spam. */
  function take(th, m) {
    var id = m.getId();
    if (known[id] || m.getDate() < since) return false;
    var from = addressOf(m.getFrom());
    if (!from) return false;
    var isCustomer = isSender(rules.senders, from), isVendor = vendorEmails.indexOf(withoutTag(from)) >= 0;
    if (own.indexOf(from) >= 0) {
      // The owner's own mail counts only when that address is on the list (for testing), and never when it is an order to a vendor.
      isVendor = false;
      if (!isCustomer || addressesOf(m.getTo()).some(function (e) { return vendorEmails.indexOf(withoutTag(e)) >= 0; })) return false;
    }
    var stranger = !isCustomer && !isVendor;
    if (stranger && (!withPdf[th.getId()] || skip.indexOf(id) >= 0)) return false;
    var pdfs = isVendor && !isCustomer ? [] : m.getAttachments().filter(isPdf);
    var numbered = hasPoNumber([m.getSubject()].concat(stranger ? pdfs.map(function (a) { return a.getName(); }) : []), rules.prefixes);
    if (stranger && !(pdfs.length && numbered)) { skip.push(id); return false; }
    var fake = /\bdmarc=fail\b/i.test(m.getHeader('Authentication-Results') || '');
    var row = {
      tenant_id: c.tenant, gmail_message_id: id, thread_id: th.getId(), from_email: from, subject: m.getSubject(), received_at: m.getDate().toISOString(), sender_failed: fake,
      kind: stranger ? 'unknown' : !isCustomer ? 'vendor_reply' : pdfs.length || numbered ? 'po' : 'artwork',
      body: trimQuoted(m.getPlainBody()).slice(0, isCustomer || stranger ? 4000 : 8000),
      attachment_paths: pdfs.map(function (a, i) { return savePdf(c, m, a, i); }),
      cc: addressesOf(m.getTo()).concat(addressesOf(m.getCc())).filter(function (e, i, all) { return e !== from && own.indexOf(e) < 0 && all.indexOf(e) === i; }).join(', ').slice(0, 1000) || null,
    };
    rest('post', '/rest/v1/email_inbox?on_conflict=tenant_id,gmail_message_id', row, { Prefer: 'resolution=ignore-duplicates' });
    if (row.kind === 'po') queued = notify('new_po', 'New PO received', row.subject || 'A customer PO arrived', '/#inbox', 'po:' + id) || queued;
    else if (row.kind === 'unknown') queued = notify('new_po', 'Is this a customer PO?', from + ': ' + (row.subject || ''), '/#inbox', 'po:' + id) || queued;
    else if (row.kind === 'vendor_reply') queued = notify('vendor_reply', 'Vendor replied', from + ': ' + (row.subject || ''), '/#inbox', 'reply:' + id) || queued;
    return !stranger && !fake;
  }

  // in:anywhere includes Spam, because a first mail from a new sender often lands there. Trash is skipped.
  GmailApp.search('in:anywhere -in:trash -in:drafts newer_than:3d').forEach(function (th) {
    var rescue = false;
    th.getMessages().forEach(function (m) {
      try { rescue = take(th, m) || rescue; } catch (e) { problem = e; console.error('mail ' + m.getId() + ' not saved: ' + e); }
    });
    // A real customer or vendor mail found in Spam is rescued to the Inbox so it is not missed there either.
    if (rescue && th.isInSpam()) th.moveToInbox();
  });
  if (skip.length !== before) PROP.setProperty('INBOX_SEEN', JSON.stringify({ rules: rulesKey, ids: skip.slice(-250) }));
  if (queued) pushSweep();
  if (problem) {
    if (typeof recordBridgeError === 'function') recordBridgeError('pullInbox', problem);
    throw problem;
  }
}

/** Run once from the editor: sets 5-minute triggers. */
function install() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('outboxTick').timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger('pullInbox').timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger('syncSheet').timeBased().everyMinutes(10).create();
  ScriptApp.newTrigger('autoReminders').timeBased().everyHours(1).create();
}
