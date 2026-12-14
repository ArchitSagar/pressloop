// Builds src/seed.json from the fake fixtures using the real parser and award rule.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parsePoPdf, validateConfig, classifyItem, isRepeat, awardCarton, slabRate, parseVendorReply, daysLate,
} from '@pressloop/core';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const cfg = validateConfig(JSON.parse(readFileSync(join(root, 'config/tenants/demo.json'), 'utf8')));
const sc = JSON.parse(readFileSync(join(root, 'fixtures/scenarios.json'), 'utf8'));
const usual: Record<string, string> = sc.history.usualVendors;
const load = Object.fromEntries(Object.keys(sc.openItemsByVendor).map((k) => [k, {
  openItems: sc.openItemsByVendor[k], delayDays: sc.delayDaysByVendor[k],
}]));
const steps = cfg.itemTypes.carton.steps;
const progress: Record<string, number> = { PIC9301: 4, PIC9302: 2, FPIC0902: 1, PIC9303: 0 };
const assignedLate: Record<string, string> = { PIC9301: 'alpha', PIC9302: 'alpha', FPIC0902: 'beta', PIC9303: 'gamma' };
const rateLate: Record<string, number> = { PIC9301: 1.3, PIC9302: 1.25, FPIC0902: 3.0, PIC9303: 4.1 };

const out: unknown[] = [];
for (const poNo of Object.keys(sc.expectations)) {
  const po = await parsePoPdf(cfg.customer.parser, new Uint8Array(readFileSync(join(root, 'fixtures/pos', `${poNo}.pdf`))));
  const replies: Record<string, { vendor: string; rate: number }[]> = {};
  for (const v of ['alpha', 'beta', 'gamma']) {
    try {
      const r = parseVendorReply(readFileSync(join(root, 'fixtures/replies', `${poNo}-${v}.eml`), 'utf8'));
      for (const x of r.rates) (replies[x.code] ??= []).push({ vendor: v, rate: x.rate });
    } catch { /* no reply file for this vendor */ }
  }
  for (const it of po.items) {
    const type = classifyItem(it.code, cfg)!;
    const repeat = isRepeat(it.code, usual);
    const base = {
      po: poNo, sr: it.srNo, code: it.code, suffix: it.codeSuffix, desc: it.description, qty: it.qty,
      poRate: it.poRate, expected: it.deliveryDate, type, repeat,
      artworkMissing: sc.artworkMissing.includes(it.code), quotes: [] as unknown[], doneSteps: [] as string[],
      vendor: null as string | null, vendorRate: null as number | null, decidedBy: null as string | null,
      stage: 'need_quote',
    };
    if (type === 'label') {
      base.vendor = 'labelworks';
      base.vendorRate = slabRate(cfg, 'labelworks', it.qty);
      base.decidedBy = 'slab';
      base.stage = 'awarded';
    } else if (assignedLate[it.code]) {
      base.vendor = assignedLate[it.code]!;
      base.vendorRate = rateLate[it.code]!;
      base.decidedBy = repeat ? 'usual-vendor' : 'lowest-rate';
      base.stage = 'in_production';
      base.doneSteps = steps.slice(0, progress[it.code]);
    } else if (repeat) {
      base.vendor = usual[it.code]!;
      base.decidedBy = 'usual-vendor';
      base.stage = 'awarded';
    } else if (replies[it.code]) {
      const q = replies[it.code]!;
      base.quotes = q;
      const a = awardCarton(q.map((x) => ({ vendorKey: x.vendor, rate: x.rate })), load, cfg);
      base.vendor = a.winner;
      base.vendorRate = a.rate;
      base.decidedBy = a.decidedBy;
      base.stage = 'quotes_in';
    }
    if (base.artworkMissing) base.stage = 'artwork_missing';
    out.push(base);
  }
}
const asOf: string = sc.asOf;
writeFileSync(join(root, 'apps/web/src/seed.json'), JSON.stringify({ asOf, steps, vendors: cfg.vendors.map(({ key, name, type }) => ({ key, name, type })), items: out }, null, 1));
console.log(out.length, 'items; late today:', (out as { expected: string }[]).filter((i) => daysLate(i.expected, asOf) > 0).length);
