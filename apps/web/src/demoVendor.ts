import { hashToken, kolkataDate, vendorStepsFor, type ItemFacts, type LookupResult, type TokenFacts, type VendorStepPorts } from '@pressloop/core';
import seed from './seed.json';
import { businessName, getSettings } from './settings';
import type { UItem } from './store';

/**
 * Demo version of the vendor-step function, kept in this browser's localStorage so the link can be opened in a new tab.
 * Nothing leaves the browser. The real one is supabase/functions/vendor-step.
 */
const LINKS = 'pl-demo-vendor-links';
const STEPS = 'pl-demo-vendor-steps';
type LinkRec = { kind: 'step' | 'session'; vendorKey: string; itemId: string | null; step: string | null; expiresAtMs: number; usedAtMs: number | null };

const read = <T,>(key: string, empty: T): T => {
  try { return JSON.parse(localStorage.getItem(key) ?? '') as T; } catch { return empty; }
};
const links = () => read<Record<string, LinkRec>>(LINKS, {});
const steps = () => read<Record<string, Record<string, string>>>(STEPS, {});

export async function registerDemoLink(token: string, rec: LinkRec): Promise<void> {
  localStorage.setItem(LINKS, JSON.stringify({ ...links(), [await hashToken(token)]: rec }));
}

/** Steps vendors confirmed in this demo, merged into the demo tracker when it starts. */
export const demoVendorSteps = () => steps();

const facts = (i: UItem, done: string[], doneOn?: Record<string, string>): ItemFacts => {
  const cfg = getSettings().steps;
  return { id: i.id, vendorId: i.vendor, code: i.code, desc: i.desc, qty: i.qty, due: i.due, kind: i.kind, inProduction: i.stage === 'in_production', delivered: i.delivered, doneSteps: done, doneOn, steps: i.kind === 'box' ? cfg.carton : cfg.label };
};
const doneOnOf = (i: UItem): Record<string, string> => ({ ...(i.steps ?? {}), ...(steps()[i.id] ?? {}) });
const doneOf = (i: UItem) => [...Object.keys(i.steps ?? {}), ...Object.keys(steps()[i.id] ?? {})];

export function demoVendorPorts(): VendorStepPorts {
  const all = seed.items as unknown as UItem[];
  const vendorName = (key: string) => (seed.vendors as { key: string; name: string }[]).find((v) => v.key === key)?.name ?? key;
  return {
    async lookup(hash): Promise<LookupResult | null> {
      const r = links()[hash];
      if (!r) return null;
      const token: TokenFacts = { tokenHash: hash, kind: r.kind, vendorId: r.vendorKey, itemId: r.itemId, step: r.step, expiresAtMs: r.expiresAtMs, usedAtMs: r.usedAtMs };
      const mine = all.filter((i) => i.vendor === r.vendorKey && (r.kind === 'session' ? i.stage === 'in_production' : i.id === r.itemId));
      return { token, vendorName: vendorName(r.vendorKey), company: businessName, items: mine.map((i) => facts(i, doneOf(i), doneOnOf(i))) };
    },
    async commit(hash, itemId, step) {
      const r = links()[hash];
      if (!r) return { status: 'invalid' };
      const item = all.find((i) => i.id === itemId);
      if (!item || item.vendor !== r.vendorKey) return { status: 'invalid' };
      if (r.kind === 'step' && r.usedAtMs !== null) return { status: 'used' };
      const date = kolkataDate(Date.now());
      const done = doneOf(item);
      if (!done.includes(step) && vendorStepsFor(item.kind, facts(item, done).steps).includes(step)) {
        localStorage.setItem(STEPS, JSON.stringify({ ...steps(), [itemId]: { ...(steps()[itemId] ?? {}), [step]: date } }));
      }
      if (r.kind === 'step') localStorage.setItem(LINKS, JSON.stringify({ ...links(), [hash]: { ...r, usedAtMs: Date.now() } }));
      return { status: done.includes(step) ? 'already_done' : 'recorded', date };
    },
  };
}
