import { daysLate } from '@pressloop/core';
import seed from './seed.json';

export type Stage = 'need_quote' | 'quotes_in' | 'awarded' | 'in_production' | 'artwork_missing';
export interface Item {
  po: string; sr: number; code: string; suffix: string | null; desc: string; qty: number; poRate: number;
  expected: string | null; type: 'carton' | 'label'; repeat: boolean; artworkMissing: boolean;
  quotes: { vendor: string; rate: number }[]; doneSteps: string[]; vendor: string | null;
  vendorRate: number | null; decidedBy: string | null; stage: Stage;
}

export const asOf: string = seed.asOf;
export const steps: string[] = seed.steps;
export const items = seed.items as Item[];
const vendorNames = Object.fromEntries(seed.vendors.map((v) => [v.key, v.name]));
export const vendorName = (k: string | null) => (k ? (vendorNames[k] ?? k) : '-');
export const late = (i: Item) => (i.stage === 'in_production' || i.stage === 'awarded' ? daysLate(i.expected, asOf) : 0);
export const profit = (i: Item) => (i.vendorRate == null ? null : (i.poRate - i.vendorRate) * i.qty);
export const inr = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN');
export const fmtDate = (iso: string | null) =>
  iso ? new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '-';

export const stageLabel: Record<Stage, string> = {
  need_quote: 'Needs quote', quotes_in: 'Quotes in', awarded: 'Awarded',
  in_production: 'In production', artwork_missing: 'Artwork missing',
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
/** Chase email body with a real HTML table. */
export function chaseHtml(vendor: string, rows: Item[]): string {
  const tr = rows.map((i) =>
    `<tr><td>${esc(i.code)}</td><td>${esc(i.desc)}</td><td>${i.qty.toLocaleString('en-IN')}</td>` +
    `<td>${fmtDate(i.expected)}</td><td>${late(i)} days</td></tr>`).join('');
  return `<p>Dear ${esc(vendorName(vendor))},</p><p>These items are past their delivery date. ` +
    `Please reply with the dispatch date for each.</p><table border="1" cellpadding="6" cellspacing="0">` +
    `<tr><th>Item Code</th><th>RM/PM Material</th><th>ORDER QTY</th><th>Due</th><th>Late</th></tr>${tr}</table><p>Thanks</p>`;
}
