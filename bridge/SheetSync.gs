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
function normCell(v) {
  if (v instanceof Date) return Utilities.formatDate(v, 'UTC', 'yyyy-MM-dd');
  return String(v == null ? '' : v).trim();
}

/** The progress spreadsheet: the one named by PROGRESS_SHEET_ID (when this script is standalone), else the one this script is attached to. */
function progressBook() {
  var id = PROP.getProperty('PROGRESS_SHEET_ID');
  return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActive();
}

/** Adds only the sheet sync trigger and leaves every other trigger alone. Safe to run more than once. */
function installSheetSync() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'syncSheet') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('syncSheet').timeBased().everyMinutes(10).create();
}

function syncSheet() {
  var c = CFG();
  var H = {};
  SYNC_HEAD.forEach(function (h, i) { H[h] = i; });
  var ss = progressBook();
  var sh = ss.getSheetByName('PressLoop') || ss.insertSheet('PressLoop');
  var rows = rest('get', '/rest/v1/po_items?tenant_id=eq.' + c.tenant + '&archived_at=is.null&select=id,sheet_extra,qty,po_rate,vendor_rate,expected_delivery,is_repeat,stage,remarks,dispatched_on,items(code,description,type),purchase_orders(po_number,po_date,created_at),vendors:assigned_vendor_id(name)&limit=3000');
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
  order.forEach(function (id) {
    var r = existing[id], cur = byId[id];
    if (!cur) return;
    var cell = r[H['Expected delivery']];
    var sheetDate = cell instanceof Date ? Utilities.formatDate(cell, 'UTC', 'yyyy-MM-dd') : String(cell || '').slice(0, 10);
    var sheetRem = String(r[H['Remarks']] || '');
    var patch = {};
    if (sheetDate && sheetDate !== String(r[H['_last_expected']] || '') && sheetDate !== cur.expected_delivery) patch.expected_delivery = sheetDate;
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
