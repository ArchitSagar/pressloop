/**
 * Nightly one-way backup of every PressLoop table into a Google Sheet, one tab per table.
 * Tabs are overwritten each run. Nothing here writes back to the database.
 * Needs Code.gs in the same project (for CFG and rest) and one more Script Property:
 *   BACKUP_SHEET_ID  the id of the "PressLoop Backup" sheet (the long part of its URL)
 * Run installBackup() once. See RESTORE.md.
 */
var BACKUP_TABLES = [
  // parents first, so a restore can load tabs in this order
  'customers', 'vendors', 'email_outbox', 'email_inbox', 'items', 'purchase_orders', 'po_items',
  'quote_requests', 'quotes', 'item_steps', 'delivery_changes', 'audit_log',
];
var CELL_MAX = 45000; // Sheets allows 50,000 characters per cell

function fetchAll(table) {
  var c = CFG();
  var out = [];
  for (var offset = 0; ; offset += 1000) {
    var page = rest('get', '/rest/v1/' + table + '?tenant_id=eq.' + c.tenant + '&order=created_at.asc.nullsfirst&limit=1000&offset=' + offset);
    out = out.concat(page);
    if (page.length < 1000) break;
  }
  return out;
}

function cell(v) {
  if (v === null || v === undefined) return '';
  var s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return s.length > CELL_MAX ? s.slice(0, CELL_MAX) + ' ...[cut]' : s;
}

function backupAll() {
  var ss = SpreadsheetApp.openById(PROP.getProperty('BACKUP_SHEET_ID'));
  var meta = [['table', 'rows']];
  BACKUP_TABLES.forEach(function (t) {
    var rows;
    try { rows = fetchAll(t); } catch (e) {
      // audit_log has no created_at; retry ordered by id
      rows = rest('get', '/rest/v1/' + t + '?tenant_id=eq.' + CFG().tenant + '&limit=100000');
    }
    var sh = ss.getSheetByName(t) || ss.insertSheet(t);
    sh.clear();
    var cols = rows.length ? Object.keys(rows[0]) : ['(empty)'];
    var data = [cols].concat(rows.map(function (r) { return cols.map(function (k) { return cell(r[k]); }); }));
    sh.getRange(1, 1, data.length, cols.length).setValues(data);
    sh.setFrozenRows(1);
    meta.push([t, rows.length]);
  });
  var m = ss.getSheetByName('_last_run') || ss.insertSheet('_last_run');
  m.clear();
  m.getRange(1, 1, meta.length + 2, 2).setValues(meta.concat([['', ''], ['last run', new Date().toISOString()]]));
}

/** Run once: nightly at about 2 am. */
function installBackup() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'backupAll') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('backupAll').timeBased().atHour(2).everyDays(1).create();
}
