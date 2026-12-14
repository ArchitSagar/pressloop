// Builds src/seed.json (demo-mode data) from the fake fixtures using the real parser and award rule.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePoPdf, validateConfig, classifyItem, isRepeat, slabRate, parseVendorReply } from '@pressloop/core';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const cfg = validateConfig(JSON.parse(readFileSync(join(root, 'config/tenants/demo.json'), 'utf8')));
const sc = JSON.parse(readFileSync(join(root, 'fixtures/scenarios.json'), 'utf8'));
const usual: Record<string, string> = sc.history.usualVendors;
const lateAssigned: Record<string, [string, number]> = {
  PIC9301: ['alpha', 1.3], PIC9302: ['alpha', 1.25], FPIC0902: ['beta', 3.0], PIC9303: ['gamma', 4.1],
};
const poDates: Record<string, string> = {};
const items: unknown[] = [];

for (const [poNo, ex] of Object.entries<Record<string, unknown>>(sc.expectations)) {
  const buf = new Uint8Array(readFileSync(join(root, 'fixtures/pos', `${poNo}.pdf`)));
  const po = await parsePoPdf(cfg.customer.parser, buf);
  if (ex.inbox) continue;
  poDates[poNo] = po.poDate!;
  const replies: Record<string, { vendor: string; rate: number }[]> = {};
  for (const v of ['alpha', 'beta', 'gamma']) {
    try {
      const r = parseVendorReply(readFileSync(join(root, 'fixtures/replies', `${poNo}-${v}.eml`), 'utf8'));
      for (const x of r.rates) (replies[x.code] ??= []).push({ vendor: v, rate: x.rate });
    } catch { /* no reply from this vendor */ }
  }
  for (const it of po.items) {
    const type = classifyItem(it.code, cfg)!;
    const rep = isRepeat(it.code, usual);
    const row: Record<string, unknown> = {
      id: `${poNo}-${it.srNo}`, po: poNo, pd: po.poDate, kind: type === 'carton' ? 'box' : 'label', code: it.code,
      desc: it.description, qty: it.qty, poRate: it.poRate, rep, artworkMissing: sc.artworkMissing.includes(it.code),
      vendor: null, usual: usual[it.code] ?? null, vendorRate: null, stage: 'new', due: it.deliveryDate, est: false,
      hold: false, delivered: false, rem: '', quotes: [],
    };
    if (type === 'label') {
      row.vendor = 'labelworks';
      row.vendorRate = slabRate(cfg, 'labelworks', it.qty);
      row.stage = poNo === 'BTPO260003' ? 'in_production' : 'awarded';
    } else if (lateAssigned[it.code]) {
      row.vendor = lateAssigned[it.code]![0];
      row.vendorRate = lateAssigned[it.code]![1];
      row.stage = 'in_production';
    } else if (rep) {
      row.vendor = usual[it.code];
      row.stage = 'awarded';
    } else if (replies[it.code]) {
      row.quotes = replies[it.code]!.map((q) => ({ vendor: q.vendor, rate: q.rate }));
      row.stage = 'quote_pending';
    }
    items.push(row);
  }
}
const newPdf = readFileSync(join(root, 'fixtures/pos/BTPO260006.pdf')).toString('base64');
writeFileSync(join(root, 'apps/web/src/seed.json'), JSON.stringify({
  asOf: sc.asOf,
  vendors: cfg.vendors.map((v) => ({ key: v.key, name: v.name, kind: v.type === 'carton' ? 'box' : 'label', email: `${v.key}@example.test` })),
  items,
  usualByCode: usual,
  newPoPdf: newPdf,
}, null, 1));
console.log(items.length, 'items');
