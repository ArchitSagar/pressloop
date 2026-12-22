import cardCsv from '../../../config/tenants/demo-label-rates.csv?raw';
import { expiryFrom, parseCardCsv, generateToken, trackerEmailHtml, trackerPlan, vendorLink, type OutboxStatus } from '@pressloop/core';
import { demoVendorSteps, registerDemoLink } from './demoVendor';
import { fmt } from './model';
import { businessName, getSettings, setSettings, withSender } from './settings';
import seed from './seed.json';
import type { Draft, ImportRow, InboxMail, OutboxView, Slip, Snapshot, Store, UItem, Vendor, Waiting } from './store';

/** In-memory store for offline demo and tests. Nothing is sent anywhere. */
export function createDemoStore(): Store {
  // The demo shows cartons too, and invented business details so an order PDF can be made.
  setSettings({
    labelsOnly: false, customer: { senders: ['purchase@biotest.example.test'], poPrefixes: ['BTPO'] },
    labelOrder: {
      company: { name: 'DEMO PRINT AND PACK PRIVATE LIMITED', address: 'First Floor, Test Street\nTest City-000000', gstin: '00DEMO0000A0Z0', email: 'demo@example.test', phone: '+91-0000000000', signatory: 'DEMO SIGNER', designation: 'DIRECTOR' },
      deliverTo: { name: 'BIOTEST PHARMACEUTICALS LIMITED', address: 'Village Test, Test Road\nTest City-000000', gstin: '00BIOT0000A0Z0', contact: 'Demo Contact', phoneEmail: 'purchase@biotest.example.test' },
      remarks: 'Please provide the COA and the shade card.', terms: 'All goods must match the approved sample, artwork and size in this Purchase Order.\nGST invoice with correct GSTIN and HSN details must be submitted at the time of delivery.',
    },
  });
  let rateCard = parseCardCsv(cardCsv).card;
  const confirmedByVendors = demoVendorSteps();
  const items: UItem[] = (seed.items as unknown as UItem[]).map((i) => ({ ...i, quotes: [...i.quotes], steps: { ...(i.steps ?? {}), ...(confirmedByVendors[i.id] ?? {}) } }));
  const vendors = (seed.vendors as Vendor[]).map((v): Vendor => ({ ...v, address: 'Plot 1, Test Industrial Area\nTest City-000000', gstin: '00VEND0000A0Z0', contact: 'Demo Vendor Contact' }));
  /** emails kept as Gmail drafts. The bridge is simulated: a pending change settles after a few seconds. */
  interface DemoOut { v: OutboxView; changedAt: number }
  let outbox: DemoOut[] = [];
  const SETTLE_MS = 4000;
  const settle = () => outbox.forEach((o) => {
    if (Date.now() - o.changedAt < SETTLE_MS) return;
    if (o.v.status === 'draft_requested') Object.assign(o.v, { status: 'gmail_draft', pendingSync: false });
    else if (o.v.status === 'send_requested') Object.assign(o.v, { status: 'sent', pendingSync: false, sentVia: 'bridge' });
    else o.v.pendingSync = false;
  });
  const addOut = (kind: string, d: Draft) => {
    const id = `ob${outbox.length + 1}`;
    outbox.unshift({ changedAt: Date.now(), v: { id, kind, status: 'draft_requested', to: d.to, subject: d.subject, html: d.html, pendingSync: true, conflict: null, gmailUrl: 'https://mail.google.com/mail/#drafts', error: null, createdAt: 'now', sentVia: null } });
  };
  const out = (id: string) => outbox.find((o) => o.v.id === id)!;
  const move = (id: string, from: OutboxStatus[], to: Partial<OutboxView>) => {
    const o = out(id);
    if (!o || !from.includes(o.v.status)) throw new Error('This email changed since you opened it. The list has been refreshed.');
    Object.assign(o.v, to);
    o.changedAt = Date.now();
  };
  const openFor = (vendorKey: string) => trackerPlan(
    items.filter((i) => i.vendor === vendorKey && i.stage === 'in_production' && !i.delivered).map((i) => ({ id: i.id, code: i.code, desc: i.desc, qty: i.qty, due: i.due, kind: i.kind, doneSteps: Object.keys(i.steps ?? {}), doneOn: i.steps })),
    (k) => (k === 'box' ? getSettings().steps.carton : getSettings().steps.label));
  const slips: Slip[] = [];
  let waiting: Waiting[] = [{ id: 'w1', who: 'BETA PACKAGING', at: '13 Dec, 6:10 pm', ids: ['BTPO260004-3'] }];
  let inbox: InboxMail[] = [{ id: 'm1', messageId: 'demo-1', cc: 'stores@biotest.example.test', fake: false, kind: 'po', from: 'purchase@biotest.example.test', subject: 'PO BTPO260006', body: '', paths: ['sample'], receivedAt: new Date().toISOString() }];
  const poMail: Snapshot['poMail'] = {};
  let n = 0;
  const find = (id: string) => items.find((i) => i.id === id)!;
  return {
    mode: 'demo',
    async load(): Promise<Snapshot> {
      settle();
      return { outbox: outbox.map((o) => ({ ...o.v })), today: seed.asOf, rateCard, poMail: { ...poMail }, failedMail: [], vendors: [...vendors], items: items.map((i) => ({ ...i, hold: i.hold || (getSettings().labelsOnly && i.kind === 'box') })), waiting: [...waiting], slips: [...slips], inbox: [...inbox], syncText: 'not connected (demo)', customerName: 'Biodeal', usualByCode: seed.usualByCode as Record<string, string> };
    },
    async importPo(po, rows: ImportRow[], messageId) {
      const mail = inbox.find((x) => messageId && x.messageId === messageId);
      if (mail) poMail[po.poNumber] = { messageId: mail.messageId, from: mail.from, cc: mail.cc, subject: mail.subject };
      for (const r of rows) {
        const usual = (seed.usualByCode as Record<string, string>)[r.code] ?? null;
        items.push({
          id: `${po.poNumber}-${r.sr}`, po: po.poNumber, pd: po.poDate ?? seed.asOf, kind: r.kind, code: r.code, desc: r.desc, qty: r.qty, poRate: r.poRate,
          rep: r.rep, artworkMissing: r.artworkMissing, vendor: r.kind === 'label' ? 'labelworks' : r.rep ? usual : null, usual, vendorRate: r.kind === 'label' ? r.vendorRate ?? null : null, cardRate: r.cardRate ?? null, paper: r.paper ?? null, orderedQty: r.qty,
          stage: r.kind === 'label' || (r.rep && usual) ? 'awarded' : 'new', due: r.expected ?? seed.asOf, est: !r.expected, hold: false, delivered: false, rem: '', quotes: [],
        });
      }
    },
    async sendQuoteRequests(_po, ids) {
      ids.forEach((id) => (find(id).stage = 'quote_pending'));
      waiting.unshift({ id: `w${++n + 1}`, who: 'carton vendors', at: 'today, now', ids: [] });
    },
    async queueGmailDrafts(_po, ids, drafts) {
      ids.forEach((id) => (find(id).stage = 'quote_pending'));
      drafts.forEach((d) => addOut('quote_request', d));
      waiting.unshift({ id: `w${++n + 1}`, who: 'carton vendors', at: 'today, now', ids: [] });
    },
    async editOutbox(id, patch) { move(id, ['draft_requested', 'gmail_draft'], { to: patch.to, subject: patch.subject, pendingSync: true }); },
    async requestSend(id) { move(id, ['gmail_draft'], { status: 'send_requested', pendingSync: true }); },
    async undoSend(id) { move(id, ['send_requested'], { status: 'gmail_draft', pendingSync: false }); },
    async markSentViaGmail(id) { move(id, ['gmail_draft', 'send_requested', 'draft_missing'], { status: 'sent', sentVia: 'gmail_manual', pendingSync: false }); },
    async recreateDraft(id) { move(id, ['draft_missing'], { status: 'draft_requested', pendingSync: true }); },
    async cancelOutbox(id) { move(id, ['draft_requested', 'gmail_draft', 'draft_missing'], { status: 'cancelled' }); outbox = outbox.filter((o) => o.v.id !== id); },
    async resolveConflict(id, keep) {
      const o = out(id);
      if (keep === 'app' && o.v.conflict) move(id, ['gmail_draft'], { to: o.v.conflict.to, subject: o.v.conflict.subject, html: o.v.conflict.html, conflict: null, pendingSync: true });
      else move(id, ['gmail_draft'], { conflict: null });
    },
    async trackerItems(vendorKey) { return openFor(vendorKey).map((l) => ({ ...l })); },
    async queueTrackerEmail(vendorKey, origin) {
      const lines = openFor(vendorKey);
      if (!lines.length) throw new Error('This vendor has no open items to track.');
      const vendor = vendors.find((v) => v.key === vendorKey)!;
      const token = generateToken();
      await registerDemoLink(token, { kind: 'session', vendorKey, itemId: null, step: null, expiresAtMs: Date.parse(expiryFrom(Date.now())), usedAtMs: null });
      const url = vendorLink(origin, token);
      addOut('other', { vendorKey, to: vendor.email, subject: `Your open jobs · ${lines.length} item${lines.length === 1 ? '' : 's'}`, html: trackerEmailHtml(vendor.name, businessName, lines.map((l) => ({ code: l.code, desc: l.desc, qty: l.qty, dueText: fmt(l.due), step: l.step, steps: l.stepper, url }))) });
      return lines.length;
    },
    async createVendorSession(vendorKey, origin) {
      const lines = openFor(vendorKey);
      if (!lines.length) throw new Error('This vendor has no open items to track.');
      const token = generateToken();
      await registerDemoLink(token, { kind: 'session', vendorKey, itemId: null, step: null, expiresAtMs: Date.parse(expiryFrom(Date.now())), usedAtMs: null });
      return { url: vendorLink(origin, token), count: lines.length };
    },
    async updateVendor(key, patch) {
      const v = vendors.find((x) => x.key === key);
      if (v) Object.assign(v, { name: patch.name, email: patch.email, phone: patch.phone || undefined, active: patch.active, slabs: patch.slabs, address: patch.address, gstin: patch.gstin, contact: patch.contact });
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
    async saveRateCard(card) { rateCard = card; },
    async setLabelRates(rates) { for (const r of rates) Object.assign(find(r.itemId), { paper: r.paper, vendorRate: r.vendorRate, cardRate: r.cardRate, rep: r.rep, ...(r.hsn !== undefined ? { hsn: r.hsn } : {}) }); },
    async resendFailed() { /* demo: nothing fails */ },
    async dismissFailed() { /* demo: nothing fails */ },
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
    async remindCustomer(who, mails) { for (const x of mails) waiting.unshift({ id: `w${++n + 1}`, who, at: 'today, now', ids: x.ids }); },
    async writeCustomer() { /* demo: nothing is sent */ },
    async trustSender(email) { setSettings(withSender(getSettings(), email)); },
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
        inbox.unshift({ id: `r${++n}`, messageId: '', cc: '', fake: false, kind: 'vendor_reply', from: `${v}@example.test`, subject: 'RE: Request for quotation', body: lines.join('\n'), paths: [], receivedAt: new Date().toISOString() });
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
