import { setSettings } from './settings';
import seed from './seed.json';
import type { Draft, ImportRow, InboxMail, Slip, Snapshot, Store, UItem, Vendor, Waiting } from './store';

/** In-memory store for offline demo and tests. Nothing is sent anywhere. */
export function createDemoStore(): Store {
  const items = (seed.items as unknown as UItem[]).map((i) => ({ ...i, quotes: [...i.quotes] }));
  const vendors = seed.vendors as Vendor[];
  const slips: Slip[] = [];
  let waiting: Waiting[] = [{ id: 'w1', who: 'BETA PACKAGING', at: '13 Dec, 6:10 pm', ids: ['BTPO260004-3'] }];
  let inbox: InboxMail[] = [{ id: 'm1', kind: 'po', from: 'purchase@biotest.example.test', subject: 'PO BTPO260006', body: '', path: 'sample', receivedAt: new Date().toISOString() }];
  let n = 0;
  const find = (id: string) => items.find((i) => i.id === id)!;
  return {
    mode: 'demo',
    async load(): Promise<Snapshot> {
      return { today: seed.asOf, vendors: [...vendors], items: items.map((i) => ({ ...i })), waiting: [...waiting], slips: [...slips], inbox: [...inbox], syncText: 'not connected (demo)', customerName: 'Biodeal', usualByCode: seed.usualByCode as Record<string, string> };
    },
    async importPo(po, rows: ImportRow[]) {
      for (const r of rows) {
        const usual = (seed.usualByCode as Record<string, string>)[r.code] ?? null;
        items.push({
          id: `${po.poNumber}-${r.sr}`, po: po.poNumber, pd: po.poDate ?? seed.asOf, kind: r.kind, code: r.code, desc: r.desc, qty: r.qty, poRate: r.poRate,
          rep: r.rep, artworkMissing: r.artworkMissing, vendor: r.kind === 'label' ? 'labelworks' : r.rep ? usual : null, usual, vendorRate: null,
          stage: r.kind === 'label' || (r.rep && usual) ? 'awarded' : 'new', due: r.expected ?? seed.asOf, est: !r.expected, hold: false, delivered: false, rem: '', quotes: [],
        });
      }
      inbox = inbox.filter((m) => m.subject !== po.poNumber && m.subject !== `PO ${po.poNumber}`);
    },
    async sendQuoteRequests(_po, ids) {
      ids.forEach((id) => (find(id).stage = 'quote_pending'));
      waiting.unshift({ id: `w${++n + 1}`, who: 'carton vendors', at: 'today, now', ids: [] });
    },
    async saveQuotes(qs) {
      for (const q of qs) {
        const i = find(q.itemId);
        i.quotes = [...i.quotes.filter((x) => x.vendor !== q.vendor), { vendor: q.vendor, rate: q.rate }];
      }
      waiting = waiting.filter((w) => w.who !== 'carton vendors');
    },
    async award(list) {
      for (const a of list) Object.assign(find(a.itemId), { vendor: a.vendor, vendorRate: a.rate, stage: 'awarded', usual: a.vendor });
    },
    async sendPo(_po, _k, ids) {
      ids.forEach((id) => (find(id).stage = 'in_production'));
    },
    async setStep(id, step, done) {
      const i = find(id);
      const s = { ...(i.steps ?? {}) };
      if (done) s[step] = seed.asOf; else delete s[step];
      i.steps = s;
    },
    async markArtwork(ids) {
      ids.forEach((id) => (find(id).artworkMissing = false));
    },
    async recordDelivery(rows) {
      for (const r of rows) {
        const i = find(r.itemId);
        if (r.arrived >= i.qty && r.arrived > 0) Object.assign(i, { delivered: true, stage: 'dispatched' });
        else if (r.arrived > 0) i.qty -= r.arrived;
      }
    },
    async setRemarks(id, text) { find(id).rem = text; },
    async setExtra(id, col, value) { const i = find(id); const e = { ...(i.extra ?? {}) }; if (value) e[col] = value; else delete e[col]; i.extra = e; },
    async setDue(id, date, reason) {
      const i = find(id);
      slips.push({ po: i.po, code: i.code, from: i.due, to: date, reason: reason || 'No reason given', at: seed.asOf });
      i.due = date;
      i.est = false;
    },
    async updateSettings(s) { setSettings(s); },
    async sendReminder(who, ids, _d: Draft, send) {
      if (send) waiting.unshift({ id: `w${++n + 1}`, who, at: 'today, now', ids });
    },
    async logReply(w, date, reason) {
      for (const id of w.ids) await this.setDue(id, date, reason);
      waiting = waiting.filter((x) => x.id !== w.id);
    },
    async addVendor(name, email, kind) {
      vendors.push({ key: name.toLowerCase().replace(/\W+/g, '-'), name, kind, email });
    },
    async markInboxDone(id) {
      inbox = inbox.filter((m) => m.id !== id);
    },
    async simulateReplies(po) {
      const mine = items.filter((i) => i.po === po && i.kind === 'box' && !i.rep);
      const names = ['alpha', 'beta', 'gamma'];
      names.forEach((v, x) => {
        const lines = mine.map((i, k) => {
          const base = Math.round(i.poRate * 80) / 100;
          if (v === 'gamma' && k === 0) return `${i.code} ${(base * 10).toFixed(2)}`;
          if (v === 'beta' && k === 1) return `${i.code} - no rate`;
          return `${i.code} ${(base + ((k + x * 2) % 5) / 100).toFixed(2)}`;
        });
        inbox.unshift({ id: `r${++n}`, kind: 'vendor_reply', from: `${v}@example.test`, subject: 'RE: Request for quotation', body: lines.join('\n'), path: null, receivedAt: new Date().toISOString() });
      });
      waiting = waiting.filter((w) => w.who !== 'carton vendors');
    },
    async fetchPdf(path) {
      if (path !== 'sample') throw new Error('not found');
      const bin = atob(seed.newPoPdf);
      return Uint8Array.from(bin, (c) => c.charCodeAt(0));
    },
  };
}
