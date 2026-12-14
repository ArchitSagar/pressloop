import { describe, expect, it } from 'vitest';
import { parsePoPdf, classifyItem } from '../src';
import { config, fixture, scenarios } from './helpers';

const cfg = config();
const exp = scenarios().expectations;

async function load(no: string) {
  return parsePoPdf(cfg.customer.parser, new Uint8Array(fixture('pos', `${no}.pdf`)));
}

describe('biodeal PO parser', () => {
  for (const no of Object.keys(exp)) {
    it(`${no}: item counts, split and no warnings`, async () => {
      const po = await load(no);
      expect(po.warnings).toEqual([]);
      expect(po.poNumber).toBe(no);
      expect(po.items.length).toBe(exp[no].items);
      const types = po.items.map((i) => classifyItem(i.code, cfg));
      expect(types.every((t) => t !== null)).toBe(true);
      expect(types.filter((t) => t === 'carton').length).toBe(exp[no].cartons);
      expect(types.filter((t) => t === 'label').length).toBe(exp[no].labels);
    });
  }

  it('reads values for a mixed PO', async () => {
    const po = await load('BTPO260001');
    expect(po.poDate).toBe('2026-12-01');
    expect(po.items[0]).toMatchObject({
      srNo: 1, code: 'PIC9101', qty: 5700, poRate: 1.45, deliveryDate: '2026-12-20',
    });
    expect(po.items[2]!.code).toBe('FPIC0901');
    expect(po.items[6]!).toMatchObject({ code: 'LAB6003', qty: 38400, poRate: 0.18 });
  });

  it('handles wrapped descriptions and (FRONT)/(BACK) suffixes', async () => {
    const po = await load('BTPO260005');
    expect(po.items[0]!.description).toContain('300 GSM/ITC SAPHIRE/DRIP OFF/UV/EMBOSSED/BSO');
    expect(po.items[1]).toMatchObject({ code: 'LAB6201', codeSuffix: '(FRONT)' });
    expect(po.items[2]).toMatchObject({ code: 'LAB6202', codeSuffix: '(BACK)' });
  });

  it('keeps rows in order across a page break', async () => {
    const po = await load('BTPO260003');
    expect(po.items.map((i) => i.srNo)).toEqual(po.items.map((_, n) => n + 1));
    expect(po.items.at(-1)!.code).toBe('LAB6121');
  });

  it('warns instead of guessing when the table is missing', async () => {
    const { parseItems } = await import('../src');
    const po = parseItems(cfg.customer.parser, [{ page: 1, x: 10, y: 10, str: 'PO No: BTPO1' }]);
    expect(po.items).toEqual([]);
    expect(po.warnings).toContain('table header not found');
  });
});
