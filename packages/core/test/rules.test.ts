import { describe, expect, it } from 'vitest';
import { awardCarton, daysLate, isRepeat, slabRate, parseVendorReply, emailBody } from '../src';
import { config, fixture, scenarios } from './helpers';

const cfg = config();
const sc = scenarios();
const load = Object.fromEntries(
  Object.keys(sc.openItemsByVendor).map((k) => [
    k,
    { openItems: sc.openItemsByVendor[k], delayDays: sc.delayDaysByVendor[k] },
  ]),
);
const reply = (f: string) => parseVendorReply(fixture('replies', f).toString('utf8'));

describe('award rule', () => {
  it('lowest rate wins', () => {
    const r = awardCarton([{ vendorKey: 'alpha', rate: 1.3 }, { vendorKey: 'beta', rate: 1.26 }], load, cfg);
    expect(r).toMatchObject({ winner: 'beta', decidedBy: 'lowest-rate' });
  });
  it('tie goes to fewer open items', () => {
    const r = awardCarton([{ vendorKey: 'alpha', rate: 1.3 }, { vendorKey: 'beta', rate: 1.3 }], load, cfg);
    expect(r).toMatchObject({ winner: 'alpha', decidedBy: 'fewest-open-items', tied: ['alpha', 'beta'] });
  });
  it('then less delay when open items are equal', () => {
    const r = awardCarton([{ vendorKey: 'beta', rate: 1.3 }, { vendorKey: 'gamma', rate: 1.3 }], load, cfg);
    expect(r).toMatchObject({ winner: 'gamma', decidedBy: 'least-delay' });
  });
  it('full tie needs the owner to pick', () => {
    const l = { a: { openItems: 1, delayDays: 1 }, b: { openItems: 1, delayDays: 1 } };
    const r = awardCarton([{ vendorKey: 'a', rate: 2 }, { vendorKey: 'b', rate: 2 }], l, cfg);
    expect(r).toMatchObject({ winner: null, decidedBy: 'manual-needed' });
  });
  it('ignores zero and junk rates; no quotes means no winner', () => {
    expect(awardCarton([{ vendorKey: 'a', rate: 0 }, { vendorKey: 'b', rate: NaN }], load, cfg).winner).toBeNull();
  });
});

describe('vendor replies feed the award', () => {
  it('reads html table, plain text and ignores quoted history', () => {
    const alpha = reply('BTPO260002-alpha.eml');
    expect(alpha.rates).toHaveLength(6);
    expect(alpha.rates.find((r) => r.code === 'PIC9999')).toBeUndefined();
    const gamma = reply('BTPO260002-gamma.eml');
    expect(gamma.rates).toEqual(expect.arrayContaining([
      { code: 'PIC9201', rate: 1.32 }, { code: 'APIC0801', rate: 2.95 }, { code: 'PTOC501', rate: 7.6 },
    ]));
    expect(gamma.rates.find((r) => r.code === 'PIC9999')).toBeUndefined();
  });
  it('a decline has no rates', () => {
    expect(reply('BTPO260005-alpha-decline.eml')).toEqual({ rates: [], noRates: true });
  });
  it('picks the manifest winners for BTPO260002', () => {
    const vendors = ['alpha', 'beta', 'gamma'];
    const byVendor = Object.fromEntries(vendors.map((v) => [v, reply(`BTPO260002-${v}.eml`)]));
    for (const [code, want] of Object.entries<string>(sc.expectations.BTPO260002.winners)) {
      const quotes = vendors.flatMap((v) => {
        const r = byVendor[v]!.rates.find((x) => x.code === code);
        return r ? [{ vendorKey: v, rate: r.rate }] : [];
      });
      expect(awardCarton(quotes, load, cfg).winner, code).toBe(want);
    }
  });
  it('emailBody strips headers', () => {
    expect(emailBody('A: b\nC: d\n\nhello')).toBe('hello');
  });
});

describe('labels, repeats and delays', () => {
  it('slab price steps by quantity', () => {
    expect(slabRate(cfg, 'labelworks', 4200)).toBe(0.36);
    expect(slabRate(cfg, 'labelworks', 9370)).toBe(0.25);
    expect(slabRate(cfg, 'labelworks', 38400)).toBe(0.16);
    expect(slabRate(cfg, 'alpha', 100)).toBeNull();
  });
  it('repeat = printed before', () => {
    const u = sc.history.usualVendors;
    expect(isRepeat('PIC9101', u)).toBe(true);
    expect(isRepeat('PIC9102', u)).toBe(false);
    expect(isRepeat('toString', u)).toBe(false);
  });
  it('days late counts only past the expected date', () => {
    expect(daysLate('2026-12-10', '2026-12-14')).toBe(4);
    expect(daysLate('2026-12-20', '2026-12-14')).toBe(0);
    expect(daysLate(null, '2026-12-14')).toBe(0);
    expect(daysLate('2026-12-10', '2026-12-14', '2026-12-12')).toBe(2);
  });
});

describe('plain-text table replies from Gmail', () => {
  const flat = ['Item Code', 'RM/PM Material', 'Order Qty', 'Rate', 'PIC8201', 'PRT. CARTON RABESEC 20 TABLET (L72xW28xH60) MM', '7,000', '2',
    'PIC8202', 'PRT. INNER CARTON LIVOZEN 10 (L90xW30xH48) MM', '10,000', '3', 'FPIC3302', 'PRT. CARTON NEUROVIT SYRUP 100 ML (L48xW48xH120) MM', '3,500', '2'].join('\r\n\r\n');
  it('reads one rate per item when every cell is on its own line', () => {
    const r = parseVendorReply('\n\n' + flat);
    expect(r.rates).toEqual([{ code: 'PIC8201', rate: 2 }, { code: 'PIC8202', rate: 3 }, { code: 'FPIC3302', rate: 2 }]);
  });
  it('skips a row whose rate cell is blank instead of reading the quantity', () => {
    const r = parseVendorReply('\n\n' + flat.replace('\r\n\r\n2', '').replace(/(PIC8201[^]*?7,000)\r\n\r\n2/, '$1'));
    expect(r.rates.find((x) => x.code === 'PIC8201')).toBeUndefined();
  });
});
