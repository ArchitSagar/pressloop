/**
 * Automatic delivery reminders. Runs hourly (see install()) and does its work once a day, at or after the hour chosen in Settings.
 *
 * Settings (tenant_settings.settings.reminders): graceDays, vendorSubject, auto = { mode, repeat, hour }.
 *   mode   'off' | 'approve' (prepare drafts the owner approves in the app) | 'auto' (send straight away)
 *   repeat 'once' (one reminder per late spell) | 'daily' (every day until the item is resolved)
 *   hour   0-23, India time
 * An item is chased when it is in production, past its due date by more than graceDays, not on hold, and its vendor has an email.
 * Late items are grouped into one email per vendor. An item stops being chased as soon as a new date is logged
 * for it (it is then no longer late) or it is delivered. Every run is written to audit_log as 'chase.auto'.
 */
var AUTO_TZ = 'Asia/Kolkata';

function autoEsc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

function autoTable(rows) {
  var th = 'style="background:#c8c8c8;border:1px solid #333;padding:4px 8px;font:bold 13px Arial,sans-serif;text-align:left"';
  var td = 'style="border:1px solid #333;padding:3px 8px;font:13px Arial,sans-serif;vertical-align:top"';
  var cols = ['PO', 'Item Code', 'RM/PM Material', 'Order Qty', 'Due', 'Status'];
  return '<table cellspacing="0" cellpadding="0" style="border-collapse:collapse;border:1px solid #333"><thead><tr>' +
    cols.map(function (c) { return '<th ' + th + '>' + autoEsc(c) + '</th>'; }).join('') + '</tr></thead><tbody>' +
    rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td ' + td + '>' + autoEsc(c) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table>';
}

function autoDay(d) { return Utilities.formatDate(d, AUTO_TZ, 'yyyy-MM-dd'); }

/** Hourly trigger entry. Acts at most once a day. */
function autoReminders() { runAutoReminders(false); }
/** Run by hand from the editor to try it now, ignoring the hour and the once-a-day guard. */
function autoRemindersNow() { runAutoReminders(true); }

function runAutoReminders(force) {
  var c = CFG();
  var set = rest('get', '/rest/v1/tenant_settings?tenant_id=eq.' + c.tenant + '&select=settings');
  var saved = (set && set[0] && set[0].settings) || {};
  var rem = saved.reminders || {};
  // Cartons stay on hold until the owner switches them back on in Settings.
  var labelsOnly = saved.labelsOnly !== false;
  var a = rem.auto || {};
  if (a.mode !== 'approve' && a.mode !== 'auto') return;
  var now = new Date();
  var today = autoDay(now);
  var props = PropertiesService.getScriptProperties();
  if (!force) {
    if (Number(Utilities.formatDate(now, AUTO_TZ, 'H')) < (a.hour == null ? 9 : Number(a.hour))) return;
    if (props.getProperty('AUTO_REMINDER_DAY') === today) return;
  }
  var grace = rem.graceDays == null ? 0 : Number(rem.graceDays);
  var subject = rem.vendorSubject || 'Delivery date needed';
  var cutoff = autoDay(new Date(now.getTime() - grace * 864e5));

  var items = rest('get', '/rest/v1/po_items?tenant_id=eq.' + c.tenant + '&archived_at=is.null&stage=eq.in_production&expected_delivery=lt.' + cutoff +
    '&select=id,qty,expected_delivery,remarks,items(code,description,type),purchase_orders(po_number),vendors(id,name,email)&limit=3000') || [];
  // When each item was last chased, and when its date last changed.
  var lastChase = {};
  (rest('get', '/rest/v1/audit_log?tenant_id=eq.' + c.tenant + '&action=in.(chase.sent,chase.auto)&select=at,action,detail&order=id.desc&limit=600') || []).forEach(function (r) {
    if (r.action === 'chase.auto' && !(r.detail && r.detail.mode === 'sent')) return;
    ((r.detail && r.detail.ids) || []).forEach(function (id) { if (!lastChase[id] || r.at > lastChase[id]) lastChase[id] = r.at; });
  });
  var lastDate = {};
  (rest('get', '/rest/v1/delivery_changes?tenant_id=eq.' + c.tenant + '&select=po_item_id,changed_at&order=changed_at.desc&limit=3000') || []).forEach(function (r) {
    if (!lastDate[r.po_item_id]) lastDate[r.po_item_id] = r.changed_at;
  });
  // Items already waiting in an unapproved draft are not drafted again.
  var pending = {};
  (rest('get', '/rest/v1/email_outbox?tenant_id=eq.' + c.tenant + '&kind=eq.chase&status=eq.draft&select=meta&limit=200') || []).forEach(function (r) {
    ((r.meta && r.meta.ids) || []).forEach(function (id) { pending[id] = true; });
  });

  var by = {};
  items.forEach(function (x) {
    if (!x.vendors || !x.vendors.email || /HOLD/i.test(x.remarks || '') || pending[x.id] || (labelsOnly && x.items.type === 'carton')) return;
    var lc = lastChase[x.id];
    var ok = !lc || (a.repeat === 'daily' ? autoDay(new Date(lc)) < today : (lastDate[x.id] && lc < lastDate[x.id]));
    if (!ok) return;
    (by[x.vendors.id] = by[x.vendors.id] || { v: x.vendors, rows: [] }).rows.push(x);
  });

  var made = 0;
  Object.keys(by).forEach(function (k) {
    var g = by[k], v = g.v;
    var rows = g.rows.sort(function (p, q) { return p.expected_delivery < q.expected_delivery ? -1 : 1; });
    var table = rows.map(function (x) {
      var days = Math.max(0, Math.round((Date.parse(today) - Date.parse(x.expected_delivery)) / 864e5));
      return [x.purchase_orders.po_number, x.items.code, x.items.description, Number(x.qty).toLocaleString('en-IN'), x.expected_delivery, days + ' days late'];
    });
    var html = '<div style="font:14px Arial,sans-serif"><p>Hello ' + autoEsc(v.name) + ',<br><br>Please confirm a firm delivery date for these items. They are past their due date:</p>' +
      autoTable(table) + '<p>Please reply in this email with the date.<br><br>Thanks,<br>Arjun Print and Pack</p></div>';
    var ids = rows.map(function (x) { return x.id; });
    var send = a.mode === 'auto';
    var row = { tenant_id: c.tenant, kind: 'chase', to_email: v.email, subject: subject + ' · ' + ids.length + ' item' + (ids.length === 1 ? '' : 's'), body_html: html,
      status: send ? 'approved' : 'draft', meta: { auto: true, who: v.name, ids: ids } };
    if (send) row.approved_at = new Date().toISOString();
    rest('post', '/rest/v1/email_outbox', row);
    rest('post', '/rest/v1/audit_log', { tenant_id: c.tenant, action: 'chase.auto', entity: 'po_items', detail: { who: v.name, ids: ids, count: ids.length, mode: send ? 'sent' : 'drafted' } });
    made++;
  });
  if (!force) props.setProperty('AUTO_REMINDER_DAY', today);
  if (made) sendApproved();
}
