import { validateConfig } from '@pressloop/core';
import cfgRaw from '../../../config/tenants/demo.json';

const cfg = validateConfig(cfgRaw);

/** The printing business's own name, from tenant config. It is the only company name a vendor ever sees. */
export const businessName = cfg.businessName;

export interface AppSettings {
  reminders: { graceDays: number; vendorSubject: string; auto: { mode: 'off' | 'approve' | 'auto'; repeat: 'once' | 'daily'; hour: number } };
  /** senders: the customer's addresses, for reading POs and for writing. "@company.com" trusts a whole company. email: the first address, for mail that is not an answer. poPrefixes: the letters PO numbers start with, so a PO from a new address is noticed. */
  customer: { email: string; artworkSubject: string; senders: string[]; poPrefixes: string[] };
  email: { quoteSubject: string; poSubject: string; gmailDrafts: boolean };
  steps: { carton: string[]; label: string[] };
  /** cartons stay visible but on hold, only labels are worked on */
  labelsOnly: boolean;
  labelOrder: LabelOrderSettings;
}

/** What the label order PDF prints besides the items. Kept in the database, because it holds real business details. */
export interface LabelOrderSettings {
  company: { name: string; address: string; gstin: string; email: string; phone: string; signatory: string; designation: string };
  deliverTo: { name: string; address: string; gstin: string; contact: string; phoneEmail: string };
  hsn: string;
  gstPct: number;
  remarks: string;
  /** one term per line */
  terms: string;
  /** added to every label PO email, one note per line */
  mailNotes: string;
}

export const DEFAULT_SETTINGS: AppSettings = {
  reminders: { graceDays: cfg.reminders.delayGraceDays, vendorSubject: 'Delivery date needed', auto: { mode: 'off', repeat: 'daily', hour: 9 } },
  customer: { email: '', artworkSubject: 'Pending artwork', senders: [], poPrefixes: [] },
  email: { quoteSubject: 'Quotation request {po} · {vendor}', poSubject: 'Purchase order {po} · {vendor}', gmailDrafts: true },
  steps: { carton: [...cfg.itemTypes.carton.steps], label: [...cfg.itemTypes.label.steps] },
  labelsOnly: true,
  labelOrder: {
    company: { name: '', address: '', gstin: '', email: '', phone: '', signatory: '', designation: '' },
    deliverTo: { name: '', address: '', gstin: '', contact: '', phoneEmail: '' },
    hsn: '48211020', gstPct: 18, remarks: '', terms: '', mailNotes: '',
  },
};

const words = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()) : []);

function readLabelOrder(v: unknown, d: LabelOrderSettings): LabelOrderSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const texts = <T extends Record<string, string>>(x: unknown, f: T): T => {
    const g = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(f).map(([k, dv]) => [k, typeof g[k] === 'string' ? g[k] : dv])) as T;
  };
  return {
    company: texts(o.company, d.company), deliverTo: texts(o.deliverTo, d.deliverTo),
    ...texts({ hsn: o.hsn, remarks: o.remarks, terms: o.terms, mailNotes: o.mailNotes }, { hsn: d.hsn, remarks: d.remarks, terms: d.terms, mailNotes: d.mailNotes }),
    gstPct: typeof o.gstPct === 'number' && o.gstPct >= 0 && o.gstPct <= 40 ? o.gstPct : d.gstPct,
  };
}

function readAuto(v: unknown, f: AppSettings['reminders']['auto']): AppSettings['reminders']['auto'] {
  const a = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  return {
    mode: a.mode === 'approve' || a.mode === 'auto' || a.mode === 'off' ? a.mode : f.mode,
    repeat: a.repeat === 'once' || a.repeat === 'daily' ? a.repeat : f.repeat,
    hour: typeof a.hour === 'number' && a.hour >= 0 && a.hour <= 23 ? a.hour : f.hour,
  };
}

let cur: AppSettings = DEFAULT_SETTINGS;
export const getSettings = () => cur;

/** Merge saved values over the defaults, so a missing or partial row still works. */
export function setSettings(saved: unknown): AppSettings {
  const s = (saved && typeof saved === 'object' ? saved : {}) as Partial<Record<Exclude<keyof AppSettings, 'labelsOnly'>, Record<string, unknown>>> & { labelsOnly?: unknown };
  const d = DEFAULT_SETTINGS;
  const str = (v: unknown, f: string) => (typeof v === 'string' && v.trim() ? v : f);
  const list = (v: unknown, f: string[]) => (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string' && x.trim()) ? (v as string[]) : f);
  // Before the list existed there was one address.
  const senders = words(Array.isArray(s.customer?.senders) ? s.customer.senders : [s.customer?.email]).map((x) => x.toLowerCase());
  cur = {
    reminders: { graceDays: typeof s.reminders?.graceDays === 'number' && s.reminders.graceDays >= 0 ? s.reminders.graceDays : d.reminders.graceDays, vendorSubject: str(s.reminders?.vendorSubject, d.reminders.vendorSubject), auto: readAuto(s.reminders?.auto, d.reminders.auto) },
    customer: { email: senders.find((x) => !x.startsWith('@')) ?? '', artworkSubject: str(s.customer?.artworkSubject, d.customer.artworkSubject), senders, poPrefixes: words(s.customer?.poPrefixes).map((x) => x.toUpperCase()) },
    email: { quoteSubject: str(s.email?.quoteSubject, d.email.quoteSubject), poSubject: str(s.email?.poSubject, d.email.poSubject), gmailDrafts: typeof s.email?.gmailDrafts === 'boolean' ? s.email.gmailDrafts : d.email.gmailDrafts },
    steps: { carton: list(s.steps?.carton, d.steps.carton), label: list(s.steps?.label, d.steps.label) },
    labelsOnly: typeof s.labelsOnly === 'boolean' ? s.labelsOnly : d.labelsOnly,
    labelOrder: readLabelOrder(s.labelOrder, d.labelOrder),
  };
  return cur;
}

export const withSender = (s: AppSettings, email: string): AppSettings => ({ ...s, customer: { ...s.customer, senders: [...new Set([...s.customer.senders, email.toLowerCase()])] } });

export const fill = (t: string, v: Record<string, string>) => t.replace(/\{(\w+)\}/g, (_, k: string) => v[k] ?? '');
