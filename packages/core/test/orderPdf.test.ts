import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractPdfItems } from '../src';
import { buildOrderPdf, orderTotals, pdfSafe, type OrderPdf } from '../src/orderPdf';

const line = (n: number) => ({ code: `LAB${6000 + n}`, desc: 'PRT. STICKER LABEL VELORA NASAL SPRAY/DROP 10 ML (W30×H37) MM (FRONT)', hsn: '48211020', due: '30-Dec-26', qty: 38400, rate: 0.16 });
const party = { name: 'LABELWORKS', address: 'Plot 1, Test Road\nTestpur 000001', gstin: '00TEST', contact: 'Test Person', phoneEmail: 'labelworks@example.test' };
const order = (n: number, over: Partial<OrderPdf> = {}): OrderPdf => ({
  title: 'PURCHASE ORDER', poNumber: 'BTPO260001', date: '12-Dec 2026',
  company: { name: 'DEMO PRINT AND PACK PRIVATE LIMITED', address: 'First Floor, Test Street\nTest City-000000', gstin: '00DEMO', email: 'demo@example.test', phone: '+91-0000000000', signatory: 'TEST SIGNER', designation: 'DIRECTOR' },
  leftTitle: 'Vendor Details-', left: party, rightTitle: 'Delivery Details', right: { ...party, name: 'BIOTEST PHARMACEUTICALS LIMITED' },
  notice: 'ALL REPEAT JOBS//MATCH PREVIOUS SUPPLY', lines: Array.from({ length: n }, (_, i) => line(i)), gstPct: 18,
  remarks: 'Please provide the COA and the shade card.', terms: ['All goods must match the approved sample.', 'GST invoice must be submitted at the time of delivery.'], supplierLabel: 'Supplier (Authorised Signatory)', ...over,
});
const words = async (o: OrderPdf) => (await extractPdfItems(await buildOrderPdf(o)));

describe('order PDF', () => {
  it('prints the header, parties, every row and the totals', async () => {
    const bytes = await buildOrderPdf(order(2));
    if (process.env.PDF_OUT) writeFileSync(process.env.PDF_OUT, await buildOrderPdf(order(22)));
    const all = (await extractPdfItems(bytes)).map((i) => i.str).join(' ');
    for (const s of ['PURCHASE ORDER', 'BTPO260001', '12-Dec 2026', 'LABELWORKS', 'BIOTEST PHARMACEUTICALS LIMITED', 'LAB6000', 'LAB6001', '38,400', '0.16', '6,144.00', '1,105.92', '12,288.00', '2,211.84', '14,499.84', 'IGST(18%)']) expect(all).toContain(s);
  });
  it('keeps all rows over several pages, inside the page, and repeats the table heading', async () => {
    const items = await words(order(60));
    const codes = new Set(items.map((i) => i.str).filter((s) => /^LAB\d{4}$/.test(s)));
    expect(codes.size).toBe(60);
    expect(items.every((i) => i.y > 0 && i.y < 595 && i.x > 0 && i.x < 842)).toBe(true);
    expect(items.filter((i) => i.str === 'Item Code').length).toBeGreaterThan(1);
  });
  it('wraps long company names inside their own box', async () => {
    const name = 'A VERY LONG TEST COMPANY NAME THAT DOES NOT FIT ON ONE LINE OF THE BOX PRIVATE LIMITED';
    const items = await words(order(1, { left: { ...party, name }, right: { ...party, name } }));
    expect(items.filter((i) => i.str.startsWith('A VERY LONG'))).toHaveLength(2);
    expect(items.every((i) => i.str !== name)).toBe(true);
  });
  it('refuses an order without items or without a rate', async () => {
    await expect(buildOrderPdf(order(0))).rejects.toThrow('no items');
    await expect(buildOrderPdf(order(1, { lines: [{ ...line(1), rate: 0 }] }))).rejects.toThrow('needs a quantity and a rate');
  });
  it('survives signs the font does not have', async () => {
    expect(pdfSafe('₹5 “a” – हिन्दी')).toMatch(/^Rs\.5 "a" - \?+$/);
    await expect(buildOrderPdf(order(1, { notice: 'हिन्दी ₹', remarks: 'A'.repeat(900) }))).resolves.toBeInstanceOf(Uint8Array);
  });
  it('adds up in paise', () => {
    const t = orderTotals([{ qty: 1003, rate: 1.23 }, { qty: 777, rate: 2.05 }], 18);
    expect(t).toMatchObject({ subtotal: 2826.54, gst: 508.77, total: 3335.31 });
  });
});
