import type { Kind, Snapshot, UItem } from './store';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const D = (s: string) => new Date(s + 'T00:00:00Z');
export const iso = (d: Date) => d.toISOString().slice(0, 10);
export const daysBetween = (a: Date, b: Date) => Math.round((a.getTime() - b.getTime()) / 864e5);
export const add = (s: string, n: number) => iso(new Date(D(s).getTime() + n * 864e5));
export const fmt = (s: string | null | undefined) => (s ? `${D(s).getUTCDate()} ${MON[D(s).getUTCMonth()]}` : '-');
export const inr = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN');
export const KN: Record<Kind, string> = { box: 'Cartons', label: 'Labels' };

/** How many of the vendors asked for rates on a PO have answered, and whether every answer has been dealt with. */
export function rateProgress(snap: Snapshot, po: string, skipMail?: string) {
  const wanted = snap.items.filter((i) => i.po === po && i.kind === 'box' && i.stage === 'quote_pending' && !i.vendor && !i.rep);
  const inV = new Set(wanted.flatMap((i) => i.quotes.filter((q) => q.rate).map((q) => q.vendor)));
  const asked = [...new Set((snap.asked ?? []).filter((a) => a.po === po).map((a) => a.vendor))];
  const all = asked.length ? asked : [...inV];
  const pending = snap.inbox.filter((m) => m.kind === 'vendor_reply' && m.id !== skipMail && wanted.some((i) => m.body.includes(i.code))).length;
  const waiting = all.filter((v) => !inV.has(v));
  return { total: all.length, got: all.length - waiting.length, waiting, pending, ready: waiting.length === 0 && pending === 0 };
}

export type Who = 'you' | 'biodeal' | 'vendor' | 'hold' | 'done';
export type Phase = 'to_quote' | 'quoting' | 'rates_in' | 'running';
export interface Job {
  po: string; kind: Kind; items: UItem[]; open: UItem[]; due: string | null; late: number; key: string;
  who: Who; step: number; msg: string; act?: string; phase: Phase;
}
export interface PoInfo {
  id: string; items: UItem[]; jobs: Job[]; op: Job[]; late: number; due: string | null; dd: number;
  st: 'done' | 'late' | 'soon' | 'hold' | 'ok'; est: boolean; pd: string; bio: boolean; you: boolean;
}

export function makeModel(snap: Snapshot, customer: string) {
  const TODAY = D(snap.today);
  const days = (s: string) => daysBetween(TODAY, D(s));
  const vname = (k: string | null) => (k ? (snap.vendors.find((v) => v.key === k)?.name ?? k) : '');
  const open = (its: UItem[]) => its.filter((i) => !i.delivered);
  const needSend = (i: UItem) => i.stage === 'awarded';

  const phaseOf = (kind: Kind, o: UItem[]): Phase => {
    if (kind === 'label') return 'running';
    const un = o.filter((i) => !i.vendor && !i.rep);
    if (!un.length) return 'running';
    if (un.some((i) => i.stage === 'new')) return 'to_quote';
    return un.some((i) => i.quotes.some((q) => q.rate != null)) ? 'rates_in' : 'quoting';
  };

  const vnames = (o: UItem[]) => {
    const v = [...new Set(o.map((i) => i.vendor).filter(Boolean))] as string[];
    return v.length ? (v.length > 2 ? v.length + ' vendors' : v.map(vname).join(' and ')) : 'vendor';
  };

  function held(kind: Kind, its: UItem[]): Pick<Job, 'who' | 'step' | 'msg' | 'act' | 'phase'> {
    const o = open(its);
    const phase = phaseOf(kind, o);
    if (!o.length) return { who: 'done', step: 99, msg: 'Delivered', phase };
    if (o.every((i) => i.hold)) return { who: 'hold', step: 0, msg: 'On hold', phase };
    if (phase === 'to_quote') return { who: 'you', step: 0, msg: 'Ask vendors for quotes', act: 'quote', phase };
    if (phase === 'quoting') return { who: 'vendor', step: 0, msg: 'Waiting for vendor rates', act: 'simrates', phase };
    if (phase === 'rates_in') return { who: 'you', step: 0, msg: 'Choose a vendor for each item', act: 'award', phase };
    const a = kind === 'box' ? 1 : 0;
    if (o.find((i) => i.artworkMissing)) return { who: 'biodeal', step: a, msg: `Waiting for ${customer} artwork`, act: 'art', phase };
    if (kind === 'label' && o.some((i) => needSend(i) && i.vendorRate == null)) return { who: 'you', step: a, msg: 'Set the missing label rates', act: 'rates', phase };
    if (o.find(needSend)) return { who: 'you', step: a + 1, msg: 'Send PO to ' + (kind === 'box' ? 'vendors' : vname(o[0]!.vendor)), act: 'sendpo', phase };
    return { who: 'vendor', step: a + 1, msg: 'With ' + vnames(o), act: 'chase', phase };
  }

  function jobInfo(po: string, kind: Kind, its: UItem[]): Job {
    const h = held(kind, its);
    const o = open(its);
    const live = o.filter((i) => !i.hold);
    const due = live.length ? live.map((i) => i.due).sort()[0]! : null;
    const late = h.who === 'hold' || !due ? 0 : Math.max(0, days(due));
    return { po, kind, items: its, open: o, due, late, key: po + kind, ...h };
  }

  function poInfo(id: string, its: UItem[]): PoInfo {
    const jobs = (['box', 'label'] as Kind[]).map((k) => jobInfo(id, k, its.filter((i) => i.kind === k))).filter((j) => j.items.length);
    const op = jobs.filter((j) => j.who !== 'done');
    const lt = op.filter((j) => j.late > 0);
    const late = lt.length ? Math.max(...lt.map((j) => j.late)) : 0;
    const dues = op.filter((j) => j.due).map((j) => j.due!).sort();
    const due = dues[0] ?? null;
    const dd = due ? -days(due) : 99;
    const st = !op.length ? 'done' : late ? 'late' : dd <= 3 ? 'soon' : op.every((j) => j.who === 'hold') ? 'hold' : 'ok';
    const est = its.some((i) => !i.delivered && i.est && i.due === due);
    return { id, items: its, jobs, op, late, due, dd, st, est, pd: its[0]!.pd, bio: op.some((j) => j.who === 'biodeal'), you: op.some((j) => j.who === 'you') };
  }

  const m = new Map<string, UItem[]>();
  snap.items.forEach((i) => m.set(i.po, [...(m.get(i.po) ?? []), i]));
  const pos = [...m].map(([k, v]) => poInfo(k, v));
  return { TODAY, days, vname, pos, poInfo, needSend, byId: new Map(snap.items.map((i) => [i.id, i])) };
}
export type Model = ReturnType<typeof makeModel>;

export function stepNames(kind: Kind, vendorName: string) {
  return kind === 'box' ? ['Quotes', 'Artwork', 'With vendor', 'Delivered'] : ['Artwork', 'With ' + vendorName, 'Delivered'];
}
