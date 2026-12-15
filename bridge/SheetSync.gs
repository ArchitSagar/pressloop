/**
 * Two-way sync between PressLoop and the owner's progress sheet (tab "PressLoop").
 *
 * The columns follow the owner's existing progress sheet, in the same order.
 * - App -> sheet (overwritten every sync): PO Number, PO Date, New/Repeat, PIC, Description, PO QTY,
 *   PO received on email, Delay, PO RATE, VENDOR RATE, Delivery date, Vendor, Stage and the six production steps.
 * - Two-way: Expected delivery and Remarks. If a cell was changed in the sheet, the app takes it.
 * - Also two-way, kept by hand: CDR received, Approval sent, Approval received, PO sent date (cartons),
 *   Invoice Qty, MRN QTY (pending), Invoice No. They are stored in the app (po_items.sheet_extra) so either side can edit them.
 * Four hidden columns at the end hold the row id and the values the app last wrote.
 * Rows are matched by id, so sorting or filtering the sheet is safe. New app rows are added at the bottom.
 * Needs the same Script Properties as Code.gs. install() adds a 10-minute trigger.
 */
var SYNC_HEAD = ['PO Number', 'PO Date', 'New/Repeat', 'PIC', 'Description', 'PO QTY', 'PO received on email', 'CDR received', 'Approval sent', 'Approval received',
  'PO sent date (cartons)', 'Delay (days since PO date)', 'PO RATE', 'VENDOR RATE', 'Invoice Qty', 'MRN QTY (pending)', 'Invoice No', 'Expected delivery',
  'Delivery date', 'Vendor', 'Remarks', 'Stage', 'Paper OK', 'Printed', 'Drip off/UV', 'Cutting', 'Pasting', 'Dispatch', 'id', '_last_expected', '_last_remarks', '_last_extra'];
var STEP_NAMES = ['Paper OK', 'Printed', 'Drip off/UV', 'Cutting', 'Pasting', 'Dispatch'];
var SHEET_ONLY = ['CDR received', 'Approval sent', 'Approval received', 'PO sent date (cartons)', 'Invoice Qty', 'MRN QTY (pending)', 'Invoice No'];

/** A sheet cell as plain text. Dates become yyyy-mm-dd so they compare with what the app stores. */
var BOOK_TZ = 'UTC';
function normCell(v) {
  // A date cell is midnight in the spreadsheet's own time zone, so it must be read in that zone, not UTC.
  if (v instanceof Date) return Utilities.formatDate(v, BOOK_TZ, 'yyyy-MM-dd');
  return String(v == null ? '' : v).trim();
}

/** The progress spreadsheet: the one named by PROGRESS_SHEET_ID (when this script is standalone), else the one this script is attached to. */
function progressBook() {
  var id = PROP.getProperty('PROGRESS_SHEET_ID');
  var ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActive();
  BOOK_TZ = ss.getSpreadsheetTimeZone() || 'UTC';
  return ss;
}

/** Adds only the sheet sync trigger and leaves every other trigger alone. Safe to run more than once. */
function installSheetSync() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'syncSheet') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('syncSheet').timeBased().everyMinutes(10).create();
}

/** Only one run at a time: the trigger sync and a repair must never overlap, or one overwrites the other's work. */
function withSheetLock(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(150000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function syncSheet() { withSheetLock(syncSheetNow); }

function syncSheetNow() {
  var c = CFG();
  var H = {};
  SYNC_HEAD.forEach(function (h, i) { H[h] = i; });
  var ss = progressBook();
  var sh = ss.getSheetByName('PressLoop') || ss.insertSheet('PressLoop');
  var rows = rest('get', '/rest/v1/po_items?tenant_id=eq.' + c.tenant + '&archived_at=is.null&select=id,sheet_extra,qty,po_rate,vendor_rate,expected_delivery,is_repeat,stage,remarks,dispatched_on,items(code,description,type),purchase_orders(po_number,po_date,created_at),vendors(name)&limit=3000');
  var steps = {};
  rest('get', '/rest/v1/item_steps?tenant_id=eq.' + c.tenant + '&done_at=not.is.null&select=po_item_id,step,done_at&limit=10000').forEach(function (s) {
    (steps[s.po_item_id] = steps[s.po_item_id] || {})[s.step] = String(s.done_at).slice(0, 10);
  });
  var byId = {};
  rows.forEach(function (x) { byId[x.id] = x; });

  // Read what is in the sheet now, keeping its row order.
  var W = SYNC_HEAD.length;
  var order = [], existing = {};
  var last = sh.getLastRow();
  // An older sheet may lack the newest hidden column, so read what is there and pad the rest.
  var rw = Math.min(sh.getLastColumn(), W);
  if (last > 1 && rw > H['id']) {
    sh.getRange(2, 1, last - 1, rw).getValues().forEach(function (r) {
      while (r.length < W) r.push('');
      var id = String(r[H['id']] || '');
      if (id) { existing[id] = r; order.push(id); }
    });
  }

  // sheet -> app
  // Safety valve: if many expected dates differ at once, something is wrong (for example a date shifted by a time zone),
  // so none of those dates are taken and a note is left in the app instead.
  var dateChanges = 0;
  order.forEach(function (id) {
    var r = existing[id], cur = byId[id];
    if (!cur) return;
    var cell = r[H['Expected delivery']];
    var sd = cell instanceof Date ? normCell(cell) : String(cell || '').slice(0, 10);
    if (sd && sd !== String(r[H['_last_expected']] || '') && sd !== cur.expected_delivery) dateChanges++;
  });
  var blockDates = dateChanges > 10;
  if (blockDates) rest('post', '/rest/v1/audit_log', { tenant_id: c.tenant, action: 'sheet.conflict', entity: 'sheet', detail: { text: dateChanges + ' expected dates changed in the sheet at once, so none were applied. Check the sheet dates.' } });
  order.forEach(function (id) {
    var r = existing[id], cur = byId[id];
    if (!cur) return;
    var cell = r[H['Expected delivery']];
    var sheetDate = cell instanceof Date ? normCell(cell) : String(cell || '').slice(0, 10);
    var sheetRem = String(r[H['Remarks']] || '');
    var patch = {};
    if (!blockDates && sheetDate && sheetDate !== String(r[H['_last_expected']] || '') && sheetDate !== cur.expected_delivery) patch.expected_delivery = sheetDate;
    if (sheetRem !== String(r[H['_last_remarks']] || '') && sheetRem !== (cur.remarks || '')) patch.remarks = sheetRem;
    // The hand-kept columns: a cell changed in the sheet is taken by the app, otherwise the app's value goes to the sheet.
    var lastExtra = {};
    try { lastExtra = JSON.parse(String(r[H['_last_extra']] || '{}')) || {}; } catch (e) { lastExtra = {}; }
    var dbExtra = cur.sheet_extra || {};
    var nextExtra = null;
    SHEET_ONLY.forEach(function (n) {
      var sv = normCell(r[H[n]]), db = String(dbExtra[n] || '');
      if (sv !== String(lastExtra[n] || '') && sv !== db) { nextExtra = nextExtra || Object.assign({}, dbExtra); if (sv) nextExtra[n] = sv; else delete nextExtra[n]; }
    });
    if (nextExtra) patch.sheet_extra = nextExtra;
    if (Object.keys(patch).length) {
      rest('patch', '/rest/v1/po_items?id=eq.' + id, patch);
      if (patch.expected_delivery) rest('post', '/rest/v1/delivery_changes', { tenant_id: c.tenant, po_item_id: id, old_date: cur.expected_delivery, new_date: patch.expected_delivery, reason: 'Edited in sheet' });
      Object.assign(cur, patch);
    }
  });

  // app -> sheet
  var ids = order.filter(function (id) { return byId[id]; });
  rows.forEach(function (x) { if (!existing[x.id]) ids.push(x.id); });
  var today = new Date();
  var out = ids.map(function (id) {
    var x = byId[id], old = existing[id] || [], st = steps[id] || {};
    var po = x.purchase_orders || {};
    var delivered = x.stage === 'dispatched' || x.stage === 'cancelled';
    var delay = '';
    if (!delivered && po.po_date) delay = Math.max(0, Math.floor((today - new Date(po.po_date + 'T00:00:00Z')) / 864e5));
    var r = new Array(W).fill('');
    r[H['PO Number']] = po.po_number || '';
    r[H['PO Date']] = po.po_date || '';
    r[H['New/Repeat']] = x.is_repeat ? 'Repeat' : 'New';
    r[H['PIC']] = x.items.code;
    r[H['Description']] = x.items.description;
    r[H['PO QTY']] = x.qty;
    r[H['PO received on email']] = po.created_at ? String(po.created_at).slice(0, 10) : '';
    r[H['Delay (days since PO date)']] = delay;
    r[H['PO RATE']] = x.po_rate;
    r[H['VENDOR RATE']] = x.vendor_rate || '';
    r[H['Expected delivery']] = x.expected_delivery || '';
    r[H['Delivery date']] = x.dispatched_on || '';
    r[H['Vendor']] = x.vendors ? x.vendors.name : '';
    r[H['Remarks']] = x.remarks || '';
    r[H['Stage']] = x.stage;
    STEP_NAMES.forEach(function (n) { r[H[n]] = st[n] || ''; });
    var ex = x.sheet_extra || {};
    SHEET_ONLY.forEach(function (n) { r[H[n]] = ex[n] || ''; });
    r[H['id']] = id;
    r[H['_last_expected']] = x.expected_delivery || '';
    r[H['_last_remarks']] = x.remarks || '';
    r[H['_last_extra']] = JSON.stringify(ex);
    return r;
  });

  // Write values only, so filters, colours and column widths set in the sheet stay.
  if (sh.getLastRow() < 1) sh.getRange(1, 1, 1, W).setValues([SYNC_HEAD]).setFontWeight('bold');
  else sh.getRange(1, 1, 1, W).setValues([SYNC_HEAD]);
  var clearRows = Math.max(sh.getLastRow() - 1, out.length);
  if (clearRows > 0) sh.getRange(2, 1, clearRows, W).clearContent();
  if (out.length) sh.getRange(2, 1, out.length, W).setValues(out);
  sh.hideColumns(H['id'] + 1, 4);
  sh.setFrozenRows(1);
  rest('post', '/rest/v1/audit_log', { tenant_id: c.tenant, action: 'sheet.synced', entity: 'sheet', detail: { rows: out.length, url: ss.getUrl() } });
}

/**
 * One-off repair after the time zone bug (every sync moved each expected date back one day).
 * Puts each item's expected date back to the last date set in the app (or the PO's original date), then clears the
 * Expected delivery column in the sheet so the next sync refills it from the app. Run once by hand.
 */
function repairDates() { withSheetLock(repairDatesNow); }

function repairDatesNow() {
  var c = CFG();
  var ss = progressBook();
  var items = rest('get', '/rest/v1/po_items?tenant_id=eq.' + c.tenant + '&archived_at=is.null&select=id,expected_delivery,original_delivery&limit=3000') || [];
  var latest = {};
  (rest('get', '/rest/v1/delivery_changes?tenant_id=eq.' + c.tenant + '&select=po_item_id,new_date,reason,changed_at&order=changed_at.desc&limit=5000') || []).forEach(function (d) {
    if (d.reason === 'Edited in sheet') return;
    if (!latest[d.po_item_id]) latest[d.po_item_id] = d.new_date;
  });
  var fixed = 0;
  items.forEach(function (x) {
    var want = latest[x.id] || x.original_delivery;
    if (!want || want === x.expected_delivery) return;
    rest('patch', '/rest/v1/po_items?id=eq.' + x.id, { expected_delivery: want });
    rest('post', '/rest/v1/delivery_changes', { tenant_id: c.tenant, po_item_id: x.id, old_date: x.expected_delivery, new_date: want, reason: 'Restored after sync fix' });
    fixed++;
  });
  var sh = ss.getSheetByName('PressLoop');
  if (sh && sh.getLastRow() > 1) {
    var head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    ['Expected delivery', '_last_expected'].forEach(function (n) {
      var col = head.indexOf(n) + 1;
      if (col > 0) sh.getRange(2, col, sh.getLastRow() - 1, 1).clearContent();
    });
  }
  rest('post', '/rest/v1/audit_log', { tenant_id: c.tenant, action: 'sheet.repaired', entity: 'sheet', detail: { restored: fixed } });
  syncSheetNow();
}
