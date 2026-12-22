import { describe, expect, it } from 'vitest';
import { checkPoMail, cleanEmail, companyDomain, isSender, poDiff, poNumbersIn, poPrefixes } from '../src';

const subject = 'Fwd: BTPM260001 , BTPM260002 , NBTOP26003 , BTPM260004 TEST PRINT';
const all = ['BTPM260001', 'BTPM260002', 'NBTOP26003', 'BTPM260004'];

it('reads every PO number of a subject or file name once', () => {
  expect(poNumbersIn(subject)).toEqual(all);
  expect(poNumbersIn('Re: btpm260001 and BTPM260001')).toEqual(['BTPM260001']);
  expect(poNumbersIn('BTPM260001_TEST_PRINT.pdf')).toEqual(['BTPM260001']);
  expect(poNumbersIn('Urgent artwork for LAB5072, call 9800000000')).toEqual([]);
});

it('with known prefixes, other numbers are ignored and small typing differences are fine', () => {
  const known = poPrefixes(['BTPM260001', 'NBTOP26003', 'BTPM260002', '77']);
  expect(known).toEqual(['BTPM', 'NBTOP']);
  expect(poNumbersIn('BTPM 260001, BTPM-260002, NBTOP26003TEST and INVX260009, BATCH240112', known)).toEqual(['BTPM260001', 'BTPM260002', 'NBTOP26003']);
});

it('takes an address out of pasted text, and refuses what is not one', () => {
  for (const x of ['Po@Cust.test', ' <po@cust.test> ', 'mailto:po@cust.test', 'po@cust.test.', 'Name <po@cust.test>']) expect(cleanEmail(x)).toBe('po@cust.test');
  for (const x of ['', 'po', 'po@cust', '@cust.test', 'a@b.test c@d.test', '"<x@y.test>"@z.test']) expect(cleanEmail(x)).toBeNull();
});

it('trusts a company, never a public mail service', () => {
  expect(companyDomain('po@cust.test')).toBe('cust.test');
  expect(companyDomain('someone@gmail.com')).toBeNull();
  expect(isSender(['po@one.test', '@cust.test'], 'Any@Cust.test')).toBe(true);
  expect(isSender(['po@one.test', '@cust.test'], 'any@notcust.test')).toBe(false);
  expect(isSender(['@cust.test'], 'any@cust.test.evil.test')).toBe(false);
});

const pos = (list: string[]) => list.map((po) => ({ po }));

describe('what a mail is', () => {
  const check = (over: Partial<Parameters<typeof checkPoMail>[0]>) => checkPoMail({ subject, known: true, read: pos(all), existing: [], ...over });
  it('one mail with four POs gives four POs', () => expect(check({})).toEqual({ state: 'po', fresh: all, missing: [], unread: 0 }));
  it('POs already in the app are not new again', () => expect(check({ existing: all.slice(0, 3) }).fresh).toEqual(['BTPM260004']));
  it('names a PO of the subject that no PDF holds, also with no PDF at all', () => {
    expect(check({ read: [{ po: 'BTPM260001' }, 'unread', { po: 'BTPM260002' }, { po: 'BTPM260004' }] })).toMatchObject({ missing: ['NBTOP26003'], unread: 1 });
    expect(check({ read: [] })).toMatchObject({ state: 'po', missing: all });
  });
  it('asks about a new sender, whatever the mail holds', () => {
    expect(check({ known: false }).state).toBe('ask');
    expect(check({ known: false, read: ['unread'] }).state).toBe('ask');
  });
  it('other mail of a known sender is not a PO', () => expect(check({ subject: 'Artwork for the new label', read: ['other'] })).toMatchObject({ state: 'other', fresh: [] }));
  it('a PDF that could not be read is never called other mail', () => expect(check({ subject: 'Order attached', read: ['unread'] })).toMatchObject({ state: 'po', unread: 1 }));
  it('waits until every PDF is read', () => expect(check({ read: [{ po: 'BTPM260001' }, null] }).state).toBe('reading'));
});

describe('a PO that arrives again', () => {
  const line = (code: string, qty: number, poRate = 1.5, deliveryDate: string | null = '2026-12-30') => ({ code, qty, poRate, deliveryDate });
  const have = [{ code: 'LAB1', qty: 100, rate: 1.5, due: '2026-12-30' }, { code: 'LAB1', qty: 200, rate: 1.5, due: '2026-12-30' }, { code: 'LAB2', qty: 50, rate: 1.5, due: null }];
  it('is the same in any row order', () => expect(poDiff([line('LAB2', 50), line('LAB1', 200), line('LAB1', 100)], have)).toEqual([]));
  it('does not guess when the first quantity is not known', () => expect(poDiff([line('LAB1', 800)], [{ code: 'LAB1', qty: null, rate: 1.5, due: null }])).toEqual([]));
  it('names each change', () => {
    expect(poDiff([line('LAB1', 100), line('LAB1', 250, 1.6, '2027-01-02'), line('LAB3', 5)], have)).toEqual([
      'LAB1: quantity 200 is now 250.', 'LAB1: rate 1.5 is now 1.6.', 'LAB1: delivery 2026-12-30 is now 2027-01-02.', 'LAB3 is new, 5 pieces.', 'LAB2 is no longer on it.']);
  });
});
