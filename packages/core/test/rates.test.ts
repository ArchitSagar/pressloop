import { describe, expect, it } from 'vitest';
import { cardProblems, cardToCsv, checkRate, flagText, labelPaper, labelSize, normSize, parseCardCsv, priceLabel, readCard, slabIndex, type RateCard } from '../src';

// Invented rates. The real card is confidential and lives only in the database.
const card = (over: Partial<RateCard> = {}): RateCard => ({
  slabs: [5000, 10000, 15000, 20000, 50000, 200000],
  rows: [
    { paper: 'CHROMO', size: '30x70', vendor: [0.9, 0.8, 0.7, 0.6, 0.5, 0.4], customer: [1.9, 1.8, 1.7, 1.6, 1.5, 1.4] },
    { paper: 'PP SILVER', size: '30x70', vendor: [2.9, 2.8, null, 2.6, 2.5, 2.4], customer: [3.9, 3.8, 3.7, 3.6, 3.5, 3.4] },
  ], ...over,
});

describe('label size', () => {
  it.each([
    ['PRT. SL. ZENTRA (75X40)MM', '40x75'], ['PRT. SL. ZENTRA (L70 x W30) MM', '30x70'], ['PRT. S.L DROPS 10 ML (W30xH37) MM (FRONT)', '30x37'],
    ['PRT. S.L DROPS (W30×H37) MM', '30x37'], ['SHAMPOO (BACK) (55X100) MM (VERTICAL DIRECTION IN ROLL FORM)', '55x100'], ['X (52.5 x 60) MM', '52.5x60'],
  ])('%s', (d, s) => expect(labelSize(d)).toBe(s));
  it('is not guessed for cartons, missing sizes or two sizes', () => {
    expect(labelSize('PRT. CARTON (38X38X70)MM')).toBeNull();
    expect(labelSize('PRT. SL. ZENTRA')).toBeNull();
    expect(labelSize('PRT. SL. (70X30) MM OR (75X40) MM')).toBeNull();
    expect(labelSize('PRT. SL. (70X30) MM (30x70)')).toBe('30x70');
  });
  it('refuses odd sizes', () => { expect(normSize('0x30')).toBeNull(); expect(normSize('70')).toBeNull(); });
});

describe('slab', () => {
  it.each([[1, 0], [5000, 0], [5001, 1], [7000, 1], [10000, 1], [20000, 3], [20001, 4], [50000, 4], [50001, 5], [200000, 5], [200001, null], [0, null]])('%i', (q, n) => expect(slabIndex(card().slabs, q)).toBe(n));
});

describe('priceLabel', () => {
  const desc = 'PRT. SL. ZENTRA (70X30) MM';
  it('gives both sides from one lookup', () => expect(priceLabel(card(), { desc, qty: 9370, paper: 'chromo' })).toMatchObject({ vendor: 0.8, customer: 1.8, slab: 10000, flag: null }));
  it('reads the paper only when it is written', () => {
    expect(labelPaper('LABEL ON PP SILVER (70X30)', ['CHROMO', 'PP SILVER'])).toBe('PP SILVER');
    expect(labelPaper('CHROMOZOME TABLETS', ['CHROMO'])).toBeNull();
  });
  it.each([
    ['no-paper', { desc, qty: 1000 }], ['no-size', { desc: 'PRT. SL.', qty: 1000, paper: 'CHROMO' }], ['not-on-card', { desc: 'X (72x20) MM', qty: 1000, paper: 'CHROMO' }],
    ['above-slabs', { desc, qty: 300000, paper: 'CHROMO' }], ['no-rate', { desc, qty: 12000, paper: 'PP SILVER' }],
  ])('flags %s', (flag, item) => { const p = priceLabel(card(), item); expect(p.flag).toBe(flag); expect(flagText(p)).not.toBe(''); });
  it('flags everything without a card', () => expect(priceLabel(null, { desc, qty: 1, paper: 'CHROMO' })).toMatchObject({ flag: 'no-card', vendor: null }));
});

it('checkRate gives the money difference over the quantity', () => {
  expect(checkRate(0.45, 0.45, 1000)).toEqual({ state: 'ok', diff: 0 });
  expect(checkRate(1.2, 1.5, 1001)).toEqual({ state: 'low', diff: -300.3 });
  expect(checkRate(0.3, 0.26, 38400)).toEqual({ state: 'high', diff: 1536 });
  expect(checkRate(0.3, null, 5)).toEqual({ state: 'unknown', diff: 0 });
});

describe('card file', () => {
  it('survives a round trip', () => {
    const { card: back, problems } = parseCardCsv(cardToCsv(card()));
    expect(problems).toEqual([]);
    expect(back).toEqual(card());
    expect(readCard(JSON.parse(JSON.stringify(back)))).toEqual(card());
  });
  const csv = (...rows: string[]) => parseCardCsv(['Paper,Size,Side,5000,10000', ...rows].join('\r\n'));
  it('catches a slipped decimal point', () => {
    const r = csv('PP SILVER,99x88,vendor,3.1,300');
    expect(r.card).toBeNull();
    expect(r.problems[0]).toContain('goes up from 3.1 to 300');
  });
  it('catches no margin, doubles, bad sizes, words and wrong headings', () => {
    expect(csv('CHROMO,70x30,vendor,1,0.9', 'CHROMO,30x70,customer,1,1').problems[0]).toContain('no margin');
    expect(csv('CHROMO,70x30,vendor,1,1', 'CHROMO,30x70,vendor,1,1').problems[0]).toContain('twice');
    expect(csv('CHROMO,big,vendor,1,1').problems[0]).toContain('not a size');
    expect(csv('CHROMO,70x30,vendor,one,1').problems[0]).toContain('not a rate');
    expect(csv('CHROMO,70x30,vendor,1,1,1').problems[0]).toContain('more rates than slabs');
    expect(parseCardCsv('a,b\n').card).toBeNull();
    expect(parseCardCsv('Paper;Size;Side;5000\n').problems[0]).toContain('semicolons');
    expect(csv('=1+1,70x30,vendor,1,1').problems[0]).toContain('cannot start with =');
  });
  it('refuses a damaged stored card', () => {
    expect(readCard(null)).toBeNull();
    expect(readCard({ ...card(), rows: [{ paper: 'CHROMO' }] })).toBeNull();
    expect(cardProblems(card({ slabs: [5, 4, 6, 7, 8, 9] })).length).toBeGreaterThan(0);
  });
});
