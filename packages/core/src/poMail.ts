const PUBLIC_MAIL = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.in', 'yahoo.co.in', 'ymail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'rediffmail.com', 'aol.com', 'proton.me', 'protonmail.com', 'zoho.com', 'zohomail.in', 'gmx.com', 'mail.com']);

/** The bare address in what someone typed or pasted ("mailto:", brackets and a trailing dot are taken off), or null. */
export function cleanEmail(text: string): string | null {
  const x = text.trim().toLowerCase().replace(/^.*<([^<>]+)>$/, '$1').replace(/^mailto:/, '').replace(/[.,;]+$/, '').trim();
  return /^[^\s@<>(),;:"[\]\\]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(x) ? x : null;
}

/** The domain of an address when a whole company can be trusted by it. Null for Gmail and other public mail, where anyone can have an address. */
export function companyDomain(email: string): string | null {
  const d = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
  return d && !PUBLIC_MAIL.has(d) ? d : null;
}

/** True when the address is on the list. "@company.com" allows everyone at that company. Same rule as isSender in bridge/Code.gs. */
export const isSender = (list: string[], from: string) => list.some((s) => (s.startsWith('@') ? from.toLowerCase().endsWith(s) : from.toLowerCase() === s));

/** The letters each PO number starts with, for example BTPM for BTPM260001. */
export const poPrefixes = (numbers: Iterable<string>) => [...new Set([...numbers].map((n) => /^([A-Z]{2,8})\d{4,}$/.exec(n.toUpperCase())?.[1] ?? '').filter(Boolean))];

/** PO numbers in a subject, for example "Fwd: BTPM260001 , NBTOP26003 TEST PRINT". With known prefixes only those count, and a space or dash inside is fine. */
export function poNumbersIn(text: string, prefixes: string[] = []): string[] {
  const start = prefixes.length ? prefixes.join('|') : '[A-Z]{3,8}';
  const re = prefixes.length ? new RegExp(`(?<![A-Z0-9])(${start})[ _-]?(\\d{4,10})(?!\\d)`, 'g') : new RegExp(`(?<![A-Z0-9])(${start})(\\d{5,10})(?![A-Z0-9])`, 'g');
  return [...new Set([...text.toUpperCase().matchAll(re)].map((m) => m[1]! + m[2]!))];
}

/** One attached PDF: a PO, a document that is something else, one that could not be opened or has no readable PO, or null while it is still being read. */
export type PdfRead = { po: string } | 'other' | 'unread' | null;

export interface PoMailCheck {
  /** reading: a PDF is still open. ask: a new sender. other: nothing about a PO. po: at least one PO, or something that may be one and needs a look. */
  state: 'reading' | 'ask' | 'other' | 'po';
  /** POs in the PDFs that are not in the app yet */
  fresh: string[];
  /** numbers in the subject that no PDF holds and that are not in the app */
  missing: string[];
  /** attached PDFs that could not be read, so nobody knows what they are */
  unread: number;
}

/** Decides what one mail is. The PDFs decide, the sender and the subject are only hints. */
export function checkPoMail(m: { subject: string; known: boolean; read: PdfRead[]; existing: Iterable<string>; prefixes?: string[] }): PoMailCheck {
  if (m.read.some((r) => r === null)) return { state: 'reading', fresh: [], missing: [], unread: 0 };
  const have = new Set([...m.existing].map((x) => x.toUpperCase()));
  const got = [...new Set(m.read.flatMap((r) => (r && typeof r === 'object' ? [r.po] : [])))];
  const fresh = got.filter((n) => !have.has(n.toUpperCase()));
  const missing = poNumbersIn(m.subject, m.prefixes).filter((n) => !have.has(n) && !got.some((g) => g.toUpperCase() === n));
  const unread = m.read.filter((r) => r === 'unread').length;
  return { state: !m.known ? 'ask' : got.length || missing.length || unread ? 'po' : 'other', fresh, missing, unread };
}

/** qty and due are null when what was first ordered is not known. */
export interface PoLine { code: string; qty: number | null; rate: number; due: string | null }

/** Every difference between a PO that arrived again and the one in the app, in plain words. Empty when they are the same. */
export function poDiff(next: { code: string; qty: number; poRate: number; deliveryDate: string | null }[], have: PoLine[]): string[] {
  const out: string[] = [];
  const left = [...have];
  // One code can stand on two rows, so an exact match is taken first.
  const rest = next.filter((n) => {
    const i = left.findIndex((h) => h.code === n.code && (h.qty === null || h.qty === n.qty) && h.rate === n.poRate && (h.due === null || n.deliveryDate === null || h.due === n.deliveryDate));
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
  for (const n of rest) {
    const i = left.findIndex((h) => h.code === n.code);
    if (i < 0) { out.push(`${n.code} is new, ${n.qty} pieces.`); continue; }
    const [h] = left.splice(i, 1);
    if (h!.qty !== null && h!.qty !== n.qty) out.push(`${n.code}: quantity ${h!.qty} is now ${n.qty}.`);
    if (h!.rate !== n.poRate) out.push(`${n.code}: rate ${h!.rate} is now ${n.poRate}.`);
    if (h!.due !== null && n.deliveryDate !== null && h!.due !== n.deliveryDate) out.push(`${n.code}: delivery ${h!.due} is now ${n.deliveryDate}.`);
  }
  left.forEach((h) => out.push(`${h.code} is no longer on it.`));
  return out;
}
