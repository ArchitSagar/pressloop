/**
 * Two-way sync between PressLoop and a Google Sheet tab named "PressLoop".
 * App -> sheet: every column. Sheet -> app: only "Expected delivery" and "Remarks".
 * A hidden column keeps the value last written by the app; if a cell differs from it,
 * the owner edited it in the sheet and that edit is applied to the app.
 * Needs the same Script Properties as Code.gs. Run syncSheet() or add a trigger.
 */
var HEAD = ['PO', 'Item code', 'Description', 'Qty', 'Type', 'Vendor', 'PO rate', 'Vendor rate', 'Expected delivery', 'Stage', 'Remarks', 'id', '_last_expected', '_last_remarks'];

function syncSheet() {
  var c = CFG();
  var sh = SpreadsheetApp.getActive().getSheetByName('PressLoop') || SpreadsheetApp.getActive().insertSheet('PressLoop');
  var rows = rest('get', '/rest/v1/po_items?tenant_id=eq.' + c.tenant + '&archived_at=is.null&select=id,qty,po_rate,vendor_rate,expected_delivery,stage,remarks,items(code,description,type),purchase_orders(po_number),vendors:assigned_vendor_id(name)&limit=3000');
  var existing = {};
  if (sh.getLastRow() > 1) {
    sh.getRange(2, 1, sh.getLastRow() - 1, HEAD.length).getValues().forEach(function (r) { existing[r[11]] = r; });
  }
  // sheet -> app
  Object.keys(existing).forEach(function (id) {
    var r = existing[id];
    var cur = rows.filter(function (x) { return x.id === id; })[0];
    if (!cur) return;
    var sheetDate = r[8] instanceof Date ? Utilities.formatDate(r[8], 'UTC', 'yyyy-MM-dd') : String(r[8] || '');
    var patch = {};
    if (sheetDate && sheetDate !== String(r[12] || '') && sheetDate !== cur.expected_delivery) patch.expected_delivery = sheetDate;
    if (String(r[10] || '') !== String(r[13] || '') && String(r[10] || '') !== (cur.remarks || '')) patch.remarks = String(r[10] || '');
    if (Object.keys(patch).length) {
      rest('patch', '/rest/v1/po_items?id=eq.' + id, patch);
      if (patch.expected_delivery) rest('post', '/rest/v1/delivery_changes', { tenant_id: c.tenant, po_item_id: id, old_date: cur.expected_delivery, new_date: patch.expected_delivery, reason: 'Edited in sheet' });
      Object.assign(cur, patch);
    }
  });
  // app -> sheet
  var out = rows.map(function (x) {
    return [x.purchase_orders.po_number, x.items.code, x.items.description, x.qty, x.items.type, x.vendors ? x.vendors.name : '', x.po_rate, x.vendor_rate || '', x.expected_delivery || '', x.stage, x.remarks || '', x.id, x.expected_delivery || '', x.remarks || ''];
  });
  sh.clear();
  sh.getRange(1, 1, 1, HEAD.length).setValues([HEAD]).setFontWeight('bold');
  if (out.length) sh.getRange(2, 1, out.length, HEAD.length).setValues(out);
  sh.hideColumns(12, 3);
  sh.setFrozenRows(1);
}
