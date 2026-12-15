import { validateConfig } from '@pressloop/core';
import cfgRaw from '../../../config/tenants/demo.json';

const cfg = validateConfig(cfgRaw);

/** The printing business's own name, from tenant config. It is the only company name a vendor ever sees. */
export const businessName = cfg.businessName;

export interface AppSettings {
  reminders: { graceDays: number; vendorSubject: string; auto: { mode: 'off' | 'approve' | 'auto'; repeat: 'once' | 'daily'; hour: number } };
  customer: { email: string; artworkSubject: string };
  email: { quoteSubject: string; poSubject: string; gmailDrafts: boolean };
  steps: { carton: string[]; label: string[] };
}

export const DEFAULT_SETTINGS: AppSettings = {
  reminders: { graceDays: cfg.reminders.delayGraceDays, vendorSubject: 'Delivery date needed', auto: { mode: 'off', repeat: 'daily', hour: 9 } },
  customer: { email: '', artworkSubject: 'Pending artwork' },
  email: { quoteSubject: 'Quotation request {po} · {vendor}', poSubject: 'Purchase order {po} · {vendor}', gmailDrafts: true },
  steps: { carton: [...cfg.itemTypes.carton.steps], label: [...cfg.itemTypes.label.steps] },
};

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
export function setSettings(saved: unknown) {
  const s = (saved && typeof saved === 'object' ? saved : {}) as Partial<Record<keyof AppSettings, Record<string, unknown>>>;
  const d = DEFAULT_SETTINGS;
  const str = (v: unknown, f: string) => (typeof v === 'string' && v.trim() ? v : f);
  const list = (v: unknown, f: string[]) => (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string' && x.trim()) ? (v as string[]) : f);
  cur = {
    reminders: { graceDays: typeof s.reminders?.graceDays === 'number' && s.reminders.graceDays >= 0 ? s.reminders.graceDays : d.reminders.graceDays, vendorSubject: str(s.reminders?.vendorSubject, d.reminders.vendorSubject), auto: readAuto(s.reminders?.auto, d.reminders.auto) },
    customer: { email: typeof s.customer?.email === 'string' ? s.customer.email : d.customer.email, artworkSubject: str(s.customer?.artworkSubject, d.customer.artworkSubject) },
    email: { quoteSubject: str(s.email?.quoteSubject, d.email.quoteSubject), poSubject: str(s.email?.poSubject, d.email.poSubject), gmailDrafts: typeof s.email?.gmailDrafts === 'boolean' ? s.email.gmailDrafts : d.email.gmailDrafts },
    steps: { carton: list(s.steps?.carton, d.steps.carton), label: list(s.steps?.label, d.steps.label) },
  };
}

export const fill = (t: string, v: Record<string, string>) => t.replace(/\{(\w+)\}/g, (_, k: string) => v[k] ?? '');
