import { describe, expect, it } from 'vitest';
import { classifyItem, parsePoPdf, parseSlashDate } from '../src';
import { config, fixture } from './helpers';

const cfg = config();
const load = () => parsePoPdf(cfg.customer.parser, new Uint8Array(fixture('pos-real', 'BPPM269999-biodeal-print.pdf')));

// Synthetic copy of Biodeal's real "Purchase Order" print: same layout and column positions, invented names, numbers and ids.
describe('biodeal real print layout', () => {
  it('is picked automatically under the saved parser key', async () => {
    const po = await load();
    expect(po.parser).toBe('biodeal-po-v2');
    expect(po.warnings).toEqual([]);
  });

  it('reads the header, every row over both pages, and the pre-tax total', async () => {
    const po = await load();
    expect(po.poNumber).toBe('BPPM269999');
    expect(po.poDate).toBe('2026-12-11');
    expect(po.items.map((i) => i.srNo)).toEqual(Array.from({ length: 22 }, (_, n) => n + 1));
    expect(po.items[0]).toMatchObject({ code: 'PIC9101', qty: 38400, poRate: 0.35, amount: 13440, deliveryDate: '2026-12-15' });
    expect(po.items[21]).toMatchObject({ code: 'LAB5067', qty: 5201, poRate: 0.5 });
    expect(po.subtotal).toBeCloseTo(po.items.reduce((s, i) => s + i.amount, 0), 2);
  });

  it('joins wrapped descriptions and keeps the (FRONT)/(BACK) words', async () => {
    const po = await load();
    expect(po.items[12]!.description).toBe('PRT. STICKER LABEL DELTRAX SHAMPOO (FRONT) (55X100) MM (VERTICAL DIRECTION IN ROLL FORM BY MACHINE)');
    expect(po.items[16]!.description).toMatch(/\(BACK\)$/);
  });

  it('reads a code that wraps onto its own line, and every carton prefix', async () => {
    const po = await load();
    expect(po.items[4]).toMatchObject({ srNo: 5, code: 'FPIC0901', qty: 3000 });
    expect(po.items.map((i) => i.code).filter((c) => /^(PIC|FPIC|APIC|PTOC)/.test(c))).toEqual(['PIC9101', 'FPIC0901', 'APIC0801', 'PTOC501', 'PIC9102']);
    expect(po.items.every((i) => classifyItem(i.code, cfg) !== null)).toBe(true);
  });

  it('turns dd/mm/yyyy into ISO dates and refuses nonsense', () => {
    expect(parseSlashDate('15/12/2026')).toBe('2026-12-15');
    expect(parseSlashDate('5/1/2027')).toBe('2027-01-05');
    expect(parseSlashDate('31/13/2026')).toBeNull();
    expect(parseSlashDate('15-Dec-26')).toBeNull();
  });
});
