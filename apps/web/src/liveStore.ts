import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { bridgeFacts, expiryFrom, generateToken, hashToken, kolkataDate, normalizePhone, readCard, trackerEmailHtml, trackerPlan, vendorLink, type OutboxStatus } from '@pressloop/core';
import { add, fmt } from './model';
import { businessName, getSettings, setSettings, withSender, type AppSettings } from './settings';
import { todayIso, type Slab, type Draft, type Kind, type OutboxView, type Snapshot, type Store, type UItem } from './store';

export const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
export const supabaseKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;
export const liveConfigured = !!(supabaseUrl && supabaseKey);
export const supabase: SupabaseClient | null = liveConfigured ? createClient(supabaseUrl!, supabaseKey!) : null;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const fail = (e: { message: string } | null) => {
  if (e) throw new Error(e.message);
};
/** Plain names of the files on an email, from their storage paths. */
const fileNames = (paths: unknown): string[] => (Array.isArray(paths) ? paths.map((p) => String(p).split('/').pop() ?? '') : []);
const kindOf = (t: string): Kind => (t === 'carton' ? 'box' : 'label');

export async function createLiveStore(db: SupabaseClient): Promise<Store> {
  const { data: mem, error: me } = await db.from('tenant_members').select('tenant_id').limit(1);
  fail(me);
  const tenantId: string | undefined = mem?.[0]?.tenant_id;
  if (!tenantId) throw new Error('Your login is not linked to a business yet.');


  const vendorRows = async () => {
    const { data, error } = await db.from('vendors').select('id,key,name,type,email,phone,active,slabs,address,gstin,contact_person').is('archived_at', null).order('key');
    fail(error);
    return (data ?? []) as Row[];
  };
  /** Fixed slab price for a quantity: the first slab the quantity fits under. */
  const slabFor = (vs: Row[], vendorId: string, qty: number): number | null => {
    const slabs = ((vs.find((v) => v.id === vendorId)?.slabs ?? []) as Slab[]).slice().sort((a, b) => a.upToQty - b.upToQty);
    return slabs.find((s) => qty <= s.upToQty)?.rate ?? null;
  };
  const activeOnly = (rows: Row[]) => rows.filter((v) => v.active);
  const vId = async (key: string) => {
    const v = activeOnly(await vendorRows()).find((x) => x.key === key);
    if (!v) throw new Error(`Unknown vendor ${key}`);
    return v.id as string;
  };
  const audit = async (action: string, entity: string, entityId?: string | null, detail?: Row) => {
    const { data: u } = await db.auth.getUser();
    await db.from('audit_log').insert({ tenant_id: tenantId, actor: u.user?.id, action, entity, entity_id: entityId ?? null, detail });
  };
  /** Insert all drafts in one call, then approve them in one call, so a slow connection cannot leave half of them behind. */
  const queueMany = async (kind: string, ds: Draft[], approve: boolean, asGmailDraft = false, meta: Row = {}) => {
    if (!ds.length) return [] as string[];
    // Files go up first: an unused file is harmless, an email pointing at a missing file is not.
    const paths = await Promise.all(ds.map((d) => Promise.all((d.attachments ?? []).map(async (a) => {
      const path = `${tenantId}/outgoing/${crypto.randomUUID()}/${a.name.replace(/[^A-Za-z0-9 ._-]+/g, '-')}`;
      const { error } = await db.storage.from('pressloop').upload(path, new Blob([new Uint8Array(a.bytes)], { type: 'application/pdf' }), { contentType: 'application/pdf' });
      fail(error);
      return path;
    }))));
    const { data, error } = await db.from('email_outbox')
      .insert(ds.map((d, n) => ({ tenant_id: tenantId, kind, to_email: d.to, subject: d.subject, body_html: d.html, meta, attachment_paths: paths[n], cc_emails: d.cc || null, reply_to_message_id: d.replyTo || null,
        ...(asGmailDraft ? { status: 'draft_requested', delivery_mode: 'gmail_draft' } : { status: 'draft' }) }))).select('id');
    fail(error);
    const ids = (data ?? []).map((r: Row) => r.id as string);
    if (approve && !asGmailDraft) {
      const { error: e2 } = await db.from('email_outbox').update({ status: 'approved', approved_at: new Date().toISOString() }).in('id', ids);
      fail(e2);
    }
    return ids;
  };
  const queue = async (kind: string, d: Draft, approve: boolean) => (await queueMany(kind, [d], approve))[0]!;
  const setDueRaw = async (itemId: string, date: string, reason: string) => {
    const { data } = await db.from('po_items').select('expected_delivery').eq('id', itemId).single();
    const { error } = await db.from('po_items').update({ expected_delivery: date }).eq('id', itemId);
    fail(error);
    await db.from('delivery_changes').insert({ tenant_id: tenantId, po_item_id: itemId, old_date: data?.expected_delivery ?? null, new_date: date, reason: reason || null });
  };

  /** Remembers the paper or the HSN code on the item itself, so the next order of the same code does not ask again. */
  const saveOnItems = async (col: 'label_paper' | 'label_hsn', list: { itemId: string; value: string | null }[]) => {
    for (const value of new Set(list.map((x) => x.value))) {
      const { error } = await db.from('items').update({ [col]: value }).in('id', list.filter((x) => x.value === value).map((x) => x.itemId));
      fail(error);
    }
  };

  /** updated_at of the settings on screen. A save goes through only when nobody saved in between (another tab, or the Gmail bridge). */
  let settingsAt: string | null = null;
  const saveSettings = async (s: AppSettings) => {
    const { data, error } = settingsAt
      ? await db.from('tenant_settings').update({ settings: s }).eq('tenant_id', tenantId).eq('updated_at', settingsAt).select('updated_at')
      : await db.from('tenant_settings').insert({ tenant_id: tenantId, settings: s }).select('updated_at');
    if (error?.code === '23505' || (!error && !data?.length)) throw new Error('the settings were changed somewhere else in the meantime. They are up to date now, so please make your change again.');
    fail(error);
    settingsAt = data![0]!.updated_at as string;
  };

  /** Changes one outbox row, but only when it is still in one of the expected states, so a stale screen cannot overwrite newer work. */
  const moveOutbox = async (id: string, from: OutboxStatus[], patch: Row, action: string) => {
    const { data, error } = await db.from('email_outbox').update(patch).eq('id', id).in('status', from).select('id');
    fail(error);
    if (!data?.length) throw new Error('This email changed since you opened it. The list has been refreshed.');
    await audit(action, 'email_outbox', id);
  };
  const openItemsOf = async (vendorKey: string) => {
    const vid = await vId(vendorKey);
    const { data, error } = await db.from('po_items')
      .select('id,qty,expected_delivery,items(code,description,type),purchase_orders(po_date)')
      .eq('assigned_vendor_id', vid).eq('stage', 'in_production').is('archived_at', null).limit(300);
    fail(error);
    const ids = (data ?? []).map((r: Row) => r.id as string);
    const { data: st, error: se } = ids.length ? await db.from('item_steps').select('po_item_id,step,done_at').in('po_item_id', ids).not('done_at', 'is', null) : { data: [] as Row[], error: null };
    fail(se);
    const done = new Map<string, string[]>();
    const doneOn = new Map<string, Record<string, string>>();
    for (const s of st ?? []) {
      done.set(s.po_item_id, [...(done.get(s.po_item_id) ?? []), s.step]);
      doneOn.set(s.po_item_id, { ...(doneOn.get(s.po_item_id) ?? {}), [s.step]: kolkataDate(Date.parse(s.done_at)) });
    }
    const cfg = getSettings().steps;
    const lines = trackerPlan((data ?? []).map((r: Row) => ({
      id: r.id, code: r.items.code, desc: r.items.description, qty: Number(r.qty), kind: kindOf(r.items.type),
      due: r.expected_delivery ?? add(r.purchase_orders?.po_date ?? todayIso(), 10), doneSteps: done.get(r.id) ?? [], doneOn: doneOn.get(r.id),
    })), (k) => (k === 'box' ? cfg.carton : cfg.label));
    return { vid, lines };
  };
  const insertTokens = async (rows: Row[]) => {
    const { error } = await db.from('vendor_step_tokens').insert(rows);
    fail(error);
  };

  return {
    mode: 'live',
    async load(): Promise<Snapshot> {
      const qPo = db
        .from('po_items')
        .select('id,sr_no,qty,po_rate,expected_delivery,is_repeat,assigned_vendor_id,vendor_rate,stage,dispatched_on,remarks,sheet_extra,card_rate,ordered_qty,original_delivery,items(code,description,type,artwork_status,usual_vendor_id,label_paper,label_hsn),purchase_orders(id,po_number,po_date,source_message_id),quotes(vendor_id,rate,superseded_at)')
        .is('archived_at', null)
        .order('created_at', { ascending: false })
        .limit(2000);
      const qSt = db.from('item_steps').select('po_item_id,step,done_at').not('done_at', 'is', null).limit(10000);
      const qAu = db.from('audit_log').select('id,action,detail,at').in('action', ['chase.sent', 'chase.replied']).order('id', { ascending: false }).limit(300);
      const qDc = db.from('delivery_changes').select('po_item_id,old_date,new_date,reason,changed_at,po_items(items(code),purchase_orders(po_number))').order('changed_at', { ascending: false }).limit(300);
      const qIb = db.from('email_inbox').select('id,kind,from_email,subject,body,attachment_paths,received_at,gmail_message_id,cc,sender_failed').is('processed_at', null).in('kind', ['po', 'unknown']).order('received_at', { ascending: false }).limit(300);
      const qVr = db.from('email_inbox').select('id,kind,from_email,subject,body,attachment_paths,received_at,gmail_message_id,cc,sender_failed').is('processed_at', null).eq('kind', 'vendor_reply').order('received_at', { ascending: false }).limit(100);
      const qPm = db.from('email_inbox').select('gmail_message_id,from_email,cc,subject').in('kind', ['po', 'unknown']).order('received_at', { ascending: false }).limit(1000);
      const qUs = db.from('items').select('code,usual_vendor_id').not('usual_vendor_id', 'is', null).limit(5000);
      const qSync = db.from('audit_log').select('at,action,detail').in('action', ['sheet.synced', 'sheet.conflict']).order('id', { ascending: false }).limit(30);
      const qAp = db.from('email_outbox').select('id,to_email,cc_emails,subject,body_html,created_at,meta,attachment_paths').eq('kind', 'chase').eq('status', 'draft').eq('meta->>auto', 'true').order('created_at', { ascending: false }).limit(50);
      const qLog = db.from('audit_log').select('at,action,detail').in('action', ['chase.auto', 'chase.sent', 'chase.cancelled']).order('id', { ascending: false }).limit(15);
      const since = new Date(Date.now() - 7 * 864e5).toISOString();
      const qOb = db.from('email_outbox').select('id,kind,to_email,subject,body_html,status,app_rev,synced_rev,conflict,gmail_message_id,error,created_at,sent_via,sent_at')
        .eq('delivery_mode', 'gmail_draft').or(`status.in.(draft_requested,gmail_draft,send_requested,draft_missing),and(status.eq.sent,sent_at.gte.${since})`).order('created_at', { ascending: false }).limit(60);
      const qBr = db.from('audit_log').select('at,action,detail').in('action', ['bridge_heartbeat', 'bridge.error']).order('at', { ascending: false }).limit(4);
      const qSet = db.from('tenant_settings').select('settings,updated_at').limit(1).maybeSingle();
      const qRc = db.from('rate_cards').select('card').order('created_at', { ascending: false }).limit(1).maybeSingle();
      const qFm = db.from('email_outbox').select('id,to_email,cc_emails,subject,body_html,attachment_paths,error,created_at').eq('status', 'failed').eq('delivery_mode', 'direct').order('created_at', { ascending: false }).limit(50);
      const qQr = db.from('quote_requests').select('vendor_id,po_id,sent_at').not('sent_at', 'is', null).limit(2000);
      const qQ = db.from('quotes').select('vendor_id,received_at,po_items(po_id)').limit(5000);
      const [vsAll, rPo, rSt, rAu, rDc, rIb, rUs, rSync, rQr, rQ, rUser, rSet, rAp, rLog, rOb, rBr, rRc, rFm, rVr, rPm] = await Promise.all([vendorRows(), qPo, qSt, qAu, qDc, qIb, qUs, qSync, qQr, qQ, db.auth.getUser(), qSet, qAp, qLog, qOb, qBr, qRc, qFm, qVr, qPm]);
      fail(rRc.error); fail(rFm.error); fail(rSet.error); fail(rIb.error); fail(rVr.error); fail(rPm.error);
      settingsAt = rSet.data?.updated_at ?? null;
      const { labelsOnly } = setSettings(rSet.data?.settings);
      const vs = activeOnly(vsAll);
      const byId = new Map(vsAll.map((v) => [v.id as string, v.key as string]));
      const { data, error } = rPo;
      fail(error);
      const items: UItem[] = (data ?? []).map((r: Row) => {
        const pd: string = r.purchase_orders.po_date ?? todayIso();
        return {
          id: r.id, po: r.purchase_orders.po_number, pd, kind: kindOf(r.items.type), code: r.items.code, desc: r.items.description,
          qty: Number(r.qty), poRate: Number(r.po_rate), rep: r.is_repeat, artworkMissing: r.items.artwork_status !== 'ok',
          vendor: r.assigned_vendor_id ? (byId.get(r.assigned_vendor_id) ?? null) : null,
          usual: r.items.usual_vendor_id ? (byId.get(r.items.usual_vendor_id) ?? null) : null,
          vendorRate: r.vendor_rate == null ? null : Number(r.vendor_rate), stage: r.stage === 'cancelled' ? 'dispatched' : r.stage,
          due: r.expected_delivery ?? add(pd, 10), est: !r.expected_delivery, hold: /HOLD/i.test(r.remarks ?? '') || (labelsOnly && r.items.type === 'carton'),
          paper: r.items.label_paper ?? null, hsn: r.items.label_hsn ?? null, cardRate: r.card_rate == null ? null : Number(r.card_rate), orderedQty: r.ordered_qty == null ? null : Number(r.ordered_qty), firstDue: r.original_delivery ?? null,
          delivered: r.stage === 'dispatched' || r.stage === 'cancelled', deliveredOn: r.dispatched_on ?? undefined, rem: r.remarks ?? '', extra: (r.sheet_extra ?? {}) as Record<string, string>,
          quotes: (r.quotes ?? []).filter((q: Row) => !q.superseded_at).map((q: Row) => ({ vendor: byId.get(q.vendor_id) ?? '?', rate: Number(q.rate) })),
        } as UItem;
      });

      const poNo = new Map<string, string>();
      for (const r of data ?? []) poNo.set((r as Row).purchase_orders.id, (r as Row).purchase_orders.po_number);
      const { data: st } = rSt;
      const stepsBy = new Map<string, Record<string, string>>();
      for (const s of st ?? []) { const m = stepsBy.get(s.po_item_id) ?? {}; m[s.step] = new Date(s.done_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); stepsBy.set(s.po_item_id, m); }
      for (const it of items) it.steps = stepsBy.get(it.id) ?? {};

      const { data: au } = rAu;
      const replied = new Set((au ?? []).filter((a: Row) => a.action === 'chase.replied').map((a: Row) => String(a.detail?.ref)));
      // A chase is answered once a new date was logged for its items after it was sent.
      const lastDate = new Map<string, number>();
      for (const d of rDc.data ?? []) { const t = Date.parse(d.changed_at); if (t > (lastDate.get(d.po_item_id) ?? 0)) lastDate.set(d.po_item_id, t); }
      const waiting = (au ?? []).filter((a: Row) => a.action === 'chase.sent' && !replied.has(String(a.id)))
        .map((a: Row) => ({ a, ids: ((a.detail?.ids ?? []) as string[]).filter((id) => (lastDate.get(id) ?? 0) < Date.parse(a.at)) }))
        .filter((x) => x.ids.length > 0 || (x.a.detail?.ids ?? []).length === 0)
        .map(({ a, ids }) => ({ id: String(a.id), who: a.detail?.who ?? '', at: new Date(a.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }), ids }));

      const { data: dc } = rDc;
      const slips = (dc ?? []).map((d: Row) => ({ po: d.po_items?.purchase_orders?.po_number ?? '', code: d.po_items?.items?.code ?? '', from: d.old_date ?? d.new_date, to: d.new_date, reason: d.reason ?? 'No reason given', at: String(d.changed_at).slice(0, 10) }));

      const fmtAt = (t: string) => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
      const syncs = (rSync.data ?? []).filter((s: Row) => s.action === 'sheet.synced');
      // Quote response time: from the request being sent to the vendor's first rate for that PO.
      const sentAt = new Map<string, number>();
      for (const q of rQr.data ?? []) sentAt.set(q.vendor_id + '|' + q.po_id, Date.parse(q.sent_at));
      const firstRate = new Map<string, number>();
      for (const q of rQ.data ?? []) { const po = (q.po_items as unknown as { po_id?: string } | null)?.po_id; if (!po) continue; const k = q.vendor_id + '|' + po; const t = Date.parse(q.received_at); if (t < (firstRate.get(k) ?? Infinity)) firstRate.set(k, t); }
      const resp = new Map<string, number[]>();
      for (const [k, t] of firstRate) { const s = sentAt.get(k); if (s == null || t < s) continue; const v = byId.get(k.split('|')[0]!); if (v) resp.set(v, [...(resp.get(v) ?? []), (t - s) / 36e5]); }
      const quoteResp = [...resp].map(([vendor, h]) => ({ vendor, n: h.length, hours: h.reduce((a, b) => a + b, 0) / h.length }));
      const ib = [...(rIb.data ?? []), ...(rVr.data ?? [])];
      const mailById = new Map((rPm.data ?? []).map((x: Row) => [x.gmail_message_id as string, x]));
      const poMail: Snapshot['poMail'] = {};
      for (const r of (data ?? []) as Row[]) {
        const x = mailById.get(r.purchase_orders.source_message_id);
        if (x?.from_email) poMail[r.purchase_orders.po_number] = { messageId: x.gmail_message_id, from: x.from_email, cc: x.cc ?? '', subject: x.subject ?? '' };
      }
      const { data: us } = rUs;
      const usualByCode = Object.fromEntries((us ?? []).map((r: Row) => [r.code, byId.get(r.usual_vendor_id) ?? '']).filter((x) => x[1]));
      return {
        today: todayIso(),
        vendors: vs.map((v) => ({ key: v.key, name: v.name, kind: kindOf(v.type), email: v.email ?? '', phone: v.phone ?? undefined, address: v.address ?? '', gstin: v.gstin ?? '', contact: v.contact_person ?? '' })),
        rateCard: readCard(rRc.data?.card),
        failedMail: (rFm.data ?? []).map((m: Row) => ({ id: m.id, cc: m.cc_emails ?? '', to: m.to_email, subject: m.subject, html: m.body_html, files: fileNames(m.attachment_paths), error: m.error ?? 'No reason given', at: fmtAt(m.created_at) })),
        items, waiting, slips,
        poMail,
        inbox: ib.map((m: Row) => ({ messageId: m.gmail_message_id ?? '', cc: m.cc ?? '', fake: !!m.sender_failed, id: m.id, kind: m.kind, from: m.from_email ?? '', subject: m.subject ?? '', body: m.body ?? '', paths: (m.attachment_paths ?? []) as string[], receivedAt: m.received_at })),
        syncText: syncs[0]?.at ? 'synced ' + fmtAt(syncs[0].at) : 'not connected yet',
        allVendors: vsAll.map((v) => ({ key: v.key, name: v.name, kind: kindOf(v.type), email: v.email ?? '', phone: v.phone ?? undefined, active: !!v.active, slabs: (v.slabs ?? undefined) as Slab[] | undefined, address: v.address ?? '', gstin: v.gstin ?? '', contact: v.contact_person ?? '' })),
        sheet: { url: String(syncs.find((s) => s.detail?.url)?.detail?.url ?? ''), last: syncs[0]?.at ? fmtAt(syncs[0].at) : null,
          history: syncs.slice(0, 5).map((s) => ({ at: fmtAt(s.at), rows: Number(s.detail?.rows ?? 0) })),
          conflicts: (rSync.data ?? []).filter((s: Row) => s.action === 'sheet.conflict').map((s: Row) => ({ at: fmtAt(s.at), text: String(s.detail?.text ?? 'A change in the sheet needs a look') })) },
        quoteResp,
        asked: (rQr.data ?? []).map((q) => ({ po: poNo.get(q.po_id) ?? '', vendor: byId.get(q.vendor_id) ?? '' })).filter((a) => a.po && a.vendor),
        settings: getSettings(),
        approvals: rAp.error ? [] : (rAp.data ?? []).map((o: Row) => ({ id: o.id, who: o.meta?.who ?? '', cc: o.cc_emails ?? '', to: o.to_email, subject: o.subject, html: o.body_html, at: fmtAt(o.created_at), ids: (o.meta?.ids ?? []) as string[], files: fileNames(o.attachment_paths) })),
        reminderLog: (rLog.data ?? []).map((l: Row) => {
          const n = (l.detail?.ids ?? []).length || l.detail?.count || 0, who = l.detail?.who ?? 'a vendor';
          const text = l.action === 'chase.auto' ? (l.detail?.mode === 'sent' ? `Sent automatically to ${who}: ${n} late item${n === 1 ? '' : 's'}` : `Prepared for your approval: ${who}, ${n} late item${n === 1 ? '' : 's'}`)
            : l.action === 'chase.cancelled' ? `Discarded the reminder to ${who}` : `Sent to ${who}: ${n} item${n === 1 ? '' : 's'}`;
          return { at: fmtAt(l.at), text };
        }),
        outbox: rOb.error ? [] : (rOb.data ?? []).map((o: Row): OutboxView => {
          const status = o.status as OutboxStatus;
          const c = o.conflict as { to?: string; subject?: string; body_html?: string } | null;
          return {
            id: o.id, kind: o.kind, status, to: o.to_email, subject: o.subject, html: o.body_html, createdAtIso: o.created_at, error: o.error ?? null, createdAt: fmtAt(o.created_at), sentVia: o.sent_via ?? null,
            pendingSync: o.app_rev > o.synced_rev || status === 'draft_requested' || status === 'send_requested',
            conflict: c ? { to: c.to ?? '', subject: c.subject ?? '', html: c.body_html ?? '' } : null,
            gmailUrl: o.gmail_message_id ? `https://mail.google.com/mail/#drafts?compose=${encodeURIComponent(o.gmail_message_id)}` : 'https://mail.google.com/mail/#drafts',
          };
        }),
        bridge: rBr.error ? undefined : bridgeFacts(rBr.data ?? []),
        account: rUser.data.user?.email ?? '',
        customerName: 'Biodeal',
        usualByCode,
      };
    },

    async importPo(po, rows, messageId) {
      // Few round trips on purpose: look up everything once, then insert in bulk.
      let { data: c } = await db.from('customers').select('id').eq('key', 'biodeal').limit(1).maybeSingle();
      if (!c) {
        const r = await db.from('customers').insert({ tenant_id: tenantId, key: 'biodeal', name: 'BIOTEST PHARMACEUTICALS LIMITED', parser: 'biodeal-po-v1' }).select('id').single();
        fail(r.error);
        c = r.data;
      }
      const customerId = c!.id as string;
      const made = await db.from('purchase_orders').insert({ tenant_id: tenantId, customer_id: customerId, po_number: po.poNumber, po_date: po.poDate, parse_warnings: po.warnings, source_message_id: messageId || null }).select('id').single();
      let p = made.data as { id: string } | null;
      if (made.error?.code === '23505') {
        // An import that broke off left the PO without items. Carry on with it, but never add to a finished one.
        const { data: old } = await db.from('purchase_orders').select('id,po_items(id)').eq('customer_id', customerId).eq('po_number', po.poNumber).limit(1).maybeSingle();
        if (old && !(old as Row).po_items.length) p = { id: old.id as string };
        else throw new Error(`PO ${po.poNumber} already exists.`);
      } else fail(made.error);
      const codes = rows.map((r) => r.code);
      const { data: have, error: he } = await db.from('items').select('id,code,usual_vendor_id,description').eq('customer_id', customerId).in('code', codes);
      fail(he);
      const byCode = new Map((have ?? []).map((x: Row) => [x.code as string, x]));
      // One code can stand on two rows of a PO, but it is one item.
      const fresh = [...new Map(rows.filter((r) => !byCode.has(r.code)).map((r) => [r.code, r])).values()];
      if (fresh.length) {
        const { data: ins, error } = await db.from('items').insert(fresh.map((r) => ({ tenant_id: tenantId, customer_id: customerId, code: r.code, type: r.kind === 'box' ? 'carton' : 'label', description: r.desc, artwork_status: r.artworkMissing ? 'missing' : 'ok' }))).select('id,code,usual_vendor_id');
        fail(error);
        (ins ?? []).forEach((x: Row) => byCode.set(x.code, x));
      }
      // An item added ahead of its first PO has only its code as description. The size is read from the description, so take it from the PO.
      const bare = (have ?? []).filter((x: Row) => x.description === x.code);
      (await Promise.all(bare.map((x: Row) => db.from('items').update({ description: rows.find((r) => r.code === x.code)!.desc }).eq('id', x.id)))).forEach((u) => fail(u.error));
      const missing = rows.filter((r) => r.artworkMissing && byCode.get(r.code) && (have ?? []).some((h: Row) => h.code === r.code)).map((r) => byCode.get(r.code)!.id);
      if (missing.length) await db.from('items').update({ artwork_status: 'missing' }).in('id', missing);
      const vsAll0 = await vendorRows();
      const live = activeOnly(vsAll0);
      const usable = (id: unknown) => (live.some((v) => v.id === id) ? (id as string) : null);
      const labelVendor = (live.find((v) => v.type === 'label')?.id as string | undefined) ?? null;
      const { data: rc, error: rce } = await db.from('rate_cards').select('id').limit(1);
      fail(rce);
      const hasCard = !!rc?.length;
      await saveOnItems('label_paper', rows.filter((r) => r.kind === 'label' && r.paper).map((r) => ({ itemId: byCode.get(r.code)!.id as string, value: r.paper! })));
      const { error } = await db.from('po_items').insert(rows.map((r) => {
        const it = byCode.get(r.code)!;
        const assigned = usable(it.usual_vendor_id) ?? (r.kind === 'label' ? labelVendor : null);
        return {
          tenant_id: tenantId, po_id: p!.id, item_id: it.id, sr_no: r.sr, qty: r.qty, po_rate: r.poRate,
          expected_delivery: r.expected, original_delivery: r.expected, is_repeat: r.rep,
          assigned_vendor_id: assigned, vendor_rate: r.kind === 'label' && assigned ? (hasCard ? r.vendorRate ?? null : slabFor(vsAll0, assigned, r.qty)) : null, card_rate: r.kind === 'label' ? r.cardRate ?? null : null, stage: assigned ? 'awarded' : 'new',
          award_decided_by: it.usual_vendor_id ? 'usual-vendor' : assigned ? 'slab' : null,
        };
      }));
      fail(error);
      await audit('po.import', 'purchase_orders', p!.id, { po: po.poNumber, items: rows.length });
    },

    async sendQuoteRequests(po, ids, drafts) {
      const { data: p } = await db.from('purchase_orders').select('id').eq('po_number', po).single();
      const outIds = await queueMany('quote_request', drafts, true);
      const vs = await vendorRows();
      const { error: eq } = await db.from('quote_requests').upsert(
        drafts.map((d, n) => ({ tenant_id: tenantId, po_id: p!.id, vendor_id: vs.find((v) => v.key === d.vendorKey)!.id, outbox_id: outIds[n] })),
        { onConflict: 'tenant_id,po_id,vendor_id' });
      fail(eq);
      const { error } = await db.from('po_items').update({ stage: 'quote_pending' }).in('id', ids);
      fail(error);
      await audit('quote.requested', 'purchase_orders', p!.id, { vendors: drafts.map((d) => d.vendorKey), items: ids.length });
    },
    async queueGmailDrafts(po, ids, drafts) {
      const { data: p } = await db.from('purchase_orders').select('id').eq('po_number', po).single();
      const outIds = await queueMany('quote_request', drafts, false, true);
      const vs = await vendorRows();
      const { error: eq } = await db.from('quote_requests').upsert(
        drafts.map((d, n) => ({ tenant_id: tenantId, po_id: p!.id, vendor_id: vs.find((v) => v.key === d.vendorKey)!.id, outbox_id: outIds[n] })),
        { onConflict: 'tenant_id,po_id,vendor_id' });
      fail(eq);
      const { error } = await db.from('po_items').update({ stage: 'quote_pending' }).in('id', ids);
      fail(error);
      await audit('quote.drafted', 'purchase_orders', p!.id, { vendors: drafts.map((d) => d.vendorKey), items: ids.length });
    },
    async editOutbox(id, patch) {
      await moveOutbox(id, ['draft_requested', 'gmail_draft'], { to_email: patch.to, subject: patch.subject }, 'outbox.edit');
    },
    async requestSend(id) { await moveOutbox(id, ['gmail_draft'], { status: 'send_requested' }, 'outbox.send_requested'); },
    async undoSend(id) { await moveOutbox(id, ['send_requested'], { status: 'gmail_draft' }, 'outbox.send_undone'); },
    async markSentViaGmail(id) {
      await moveOutbox(id, ['gmail_draft', 'send_requested', 'draft_missing'], { status: 'sent', sent_via: 'gmail_manual', sent_at: new Date().toISOString() }, 'outbox.marked_sent');
    },
    async recreateDraft(id) { await moveOutbox(id, ['draft_missing'], { status: 'draft_requested' }, 'outbox.recreate'); },
    async cancelOutbox(id) { await moveOutbox(id, ['draft_requested', 'gmail_draft', 'draft_missing'], { status: 'cancelled' }, 'outbox.cancel'); },
    async resolveConflict(id, keep) {
      if (keep === 'gmail') { await moveOutbox(id, ['gmail_draft'], { conflict: null }, 'outbox.conflict_gmail_kept'); return; }
      const { data, error } = await db.from('email_outbox').select('conflict').eq('id', id).single();
      fail(error);
      const mine = data?.conflict as { to?: string; subject?: string; body_html?: string } | null;
      if (!mine) return;
      await moveOutbox(id, ['gmail_draft'], { to_email: mine.to, subject: mine.subject, body_html: mine.body_html, conflict: null }, 'outbox.conflict_app_kept');
    },
    async trackerItems(vendorKey) {
      const { lines } = await openItemsOf(vendorKey);
      return lines.map((l) => ({ itemId: l.itemId, code: l.code, desc: l.desc, qty: l.qty, due: l.due, step: l.step }));
    },
    async queueTrackerEmail(vendorKey, origin) {
      const { vid, lines } = await openItemsOf(vendorKey);
      if (!lines.length) throw new Error('This vendor has no open items to track.');
      const vs = await vendorRows();
      const vendor = vs.find((v) => v.id === vid)!;
      if (!vendor.email) throw new Error('Add this vendor\'s email address first (Settings, Vendors).');
      // One link per vendor (a session token): it lists every open item, each with its own Confirm, and stays valid for 14 days.
      const token = generateToken();
      // The token goes in first: if the mail could not be saved, an unused link is harmless. A mail with a dead link would not be.
      await insertTokens([{ tenant_id: tenantId, token_hash: await hashToken(token), kind: 'session', vendor_id: vid, expires_at: expiryFrom(Date.now()) }]);
      const url = vendorLink(origin, token);
      const html = trackerEmailHtml(vendor.name, businessName, lines.map((l) => ({ code: l.code, desc: l.desc, qty: l.qty, dueText: fmt(l.due), step: l.step, steps: l.stepper, url })));
      await queueMany('other', [{ vendorKey, to: vendor.email, subject: `Your open jobs · ${lines.length} item${lines.length === 1 ? '' : 's'}`, html }], false, true, { tracker: vendorKey });
      await audit('tracker.drafted', 'vendors', vid, { items: lines.length });
      return lines.length;
    },
    async createVendorSession(vendorKey, origin) {
      const { vid, lines } = await openItemsOf(vendorKey);
      if (!lines.length) throw new Error('This vendor has no open items to track.');
      const token = generateToken();
      await insertTokens([{ tenant_id: tenantId, token_hash: await hashToken(token), kind: 'session', vendor_id: vid, expires_at: expiryFrom(Date.now()) }]);
      await audit('tracker.whatsapp_link', 'vendors', vid, { items: lines.length });
      return { url: vendorLink(origin, token), count: lines.length };
    },
    async saveQuotes(qs, inboxId) {
      const vs = await vendorRows();
      const vidOf = (k: string) => vs.find((v) => v.key === k)?.id as string;
      await Promise.all(qs.map(async (q) => {
        const vid = vidOf(q.vendor);
        await db.from('quotes').update({ superseded_at: new Date().toISOString() }).eq('po_item_id', q.itemId).eq('vendor_id', vid).is('superseded_at', null);
        const { error } = await db.from('quotes').insert({ tenant_id: tenantId, po_item_id: q.itemId, vendor_id: vid, rate: q.rate, source: inboxId ? 'email' : 'phone', inbox_id: inboxId ?? null });
        fail(error);
      }));
      if (inboxId) await db.from('email_inbox').update({ processed_at: new Date().toISOString() }).eq('id', inboxId);
    },
    async award(list) {
      const vs = await vendorRows();
      await Promise.all(list.map(async (a) => {
        const vid = vs.find((v) => v.key === a.vendor)?.id as string;
        const { data: pi } = await db.from('po_items').select('item_id').eq('id', a.itemId).single();
        const { error } = await db.from('po_items').update({ assigned_vendor_id: vid, vendor_rate: a.rate, award_decided_by: a.decidedBy, stage: 'awarded' }).eq('id', a.itemId);
        fail(error);
        if (pi?.item_id) await db.from('items').update({ usual_vendor_id: vid }).eq('id', pi.item_id);
      }));
      await audit('award', 'po_items', null, { count: list.length });
    },
    async sendPo(po, kind, ids, drafts) {
      // Take the items first. A second tab or a second tap finds them taken and sends nothing.
      const { data: sent, error } = await db.from('po_items').update({ stage: 'in_production' }).in('id', ids).eq('stage', 'awarded').select('id,item_id,assigned_vendor_id');
      fail(error);
      const taken = (sent ?? []) as Row[];
      const undo = async () => { if (taken.length) await db.from('po_items').update({ stage: 'awarded' }).in('id', taken.map((r) => r.id)); };
      if (taken.length !== ids.length) { await undo(); throw new Error('Some items were already sent. Nothing was sent again.'); }
      try { await queueMany('purchase_order', drafts, true); } catch (e) { await undo(); throw e; }
      if (kind === 'label') {
        // Sending a label order is its award, so the item counts as a repeat next time. The order is out by now, so a failure here must not look like a failed send.
        for (const v of new Set(taken.map((r) => r.assigned_vendor_id as string))) {
          const { error: e2 } = await db.from('items').update({ usual_vendor_id: v }).in('id', taken.filter((r) => r.assigned_vendor_id === v).map((r) => r.item_id));
          if (e2) console.error('usual vendor not saved', e2);
        }
      }
      await audit('po.sent', 'po_items', null, { po, kind, items: ids.length });
    },
    async saveRateCard(card) {
      const { error } = await db.from('rate_cards').insert({ tenant_id: tenantId, card });
      fail(error);
      await audit('rates.saved', 'rate_cards', null, { rows: card.rows.length });
    },
    async setLabelRates(rates) {
      const { data, error } = await db.from('po_items').select('id,item_id').in('id', rates.map((r) => r.itemId));
      fail(error);
      const itemOf = new Map((data ?? []).map((r: Row) => [r.id as string, r.item_id as string]));
      // Only before the order is sent: after that the rate is what was agreed.
      const done = await Promise.all(rates.map((r) => db.from('po_items').update({ vendor_rate: r.vendorRate, card_rate: r.cardRate, is_repeat: r.rep }).eq('id', r.itemId).eq('stage', 'awarded').select('id')));
      done.forEach((d) => fail(d.error));
      const saved = rates.filter((r, n) => done[n]!.data?.length && itemOf.has(r.itemId));
      await saveOnItems('label_paper', saved.filter((r) => r.paper).map((r) => ({ itemId: itemOf.get(r.itemId)!, value: r.paper })));
      await saveOnItems('label_hsn', saved.filter((r) => r.hsn !== undefined).map((r) => ({ itemId: itemOf.get(r.itemId)!, value: r.hsn! })));
      if (done.some((d) => !d.data?.length)) throw new Error('Some labels were already sent to the vendor, so they were not changed.');
      await audit('rates.set', 'po_items', null, { items: rates.length });
    },
    async resendFailed(id, to) {
      // The same row goes back in the queue, so a double tap cannot make a second email.
      const { data, error } = await db.from('email_outbox').update({ status: 'approved', to_email: to, approved_at: new Date().toISOString() }).eq('id', id).eq('status', 'failed').select('id');
      fail(error);
      if (!data?.length) throw new Error('This email was already queued or put aside.');
      await audit('outbox.resent', 'email_outbox', id);
    },
    async dismissFailed(id) {
      const { error } = await db.from('email_outbox').update({ status: 'cancelled' }).eq('id', id).eq('status', 'failed');
      fail(error);
      await audit('outbox.dismissed', 'email_outbox', id);
    },
    async setStep(itemId, step, done) {
      const { error } = await db.from('item_steps').upsert(
        { tenant_id: tenantId, po_item_id: itemId, step, done_at: done ? new Date().toISOString() : null, done_by: 'owner' },
        { onConflict: 'tenant_id,po_item_id,step' });
      fail(error);
    },
    async markArtwork(ids) {
      const { data } = await db.from('po_items').select('item_id').in('id', ids);
      const { error } = await db.from('items').update({ artwork_status: 'ok' }).in('id', (data ?? []).map((r: Row) => r.item_id));
      fail(error);
    },
    async recordDelivery(rows) {
      for (const r of rows) {
        if (r.arrived <= 0) continue;
        const { data: pi } = await db.from('po_items').select('qty').eq('id', r.itemId).single();
        const qty = Number(pi?.qty ?? 0);
        const patch = r.arrived >= qty ? { stage: 'dispatched', dispatched_on: todayIso() } : { qty: qty - r.arrived };
        const { error } = await db.from('po_items').update(patch).eq('id', r.itemId);
        fail(error);
      }
    },
    async approveReminder(a) {
      const { error } = await db.from('email_outbox').update({ status: 'approved', approved_at: new Date().toISOString() }).eq('id', a.id).eq('status', 'draft');
      fail(error);
      await audit('chase.sent', 'po_items', null, { who: a.who, ids: a.ids, approved: true });
    },
    async cancelReminder(a) {
      const { error } = await db.from('email_outbox').update({ status: 'cancelled' }).eq('id', a.id).eq('status', 'draft');
      fail(error);
      await audit('chase.cancelled', 'po_items', null, { who: a.who, ids: a.ids });
    },
    async setRemarks(id, text) {
      const { error } = await db.from('po_items').update({ remarks: text || null }).eq('id', id);
      fail(error);
    },
    async setExtra(id, col, value) {
      const { data, error } = await db.from('po_items').select('sheet_extra').eq('id', id).single();
      fail(error);
      const next = { ...((data?.sheet_extra ?? {}) as Record<string, string>) };
      if (value) next[col] = value; else delete next[col];
      const { error: e2 } = await db.from('po_items').update({ sheet_extra: next }).eq('id', id);
      fail(e2);
    },
    async setDue(id, date, reason) {
      await setDueRaw(id, date, reason);
    },
    async sendReminder(who, ids, d, send) {
      await queue('chase', d, send);
      if (send) await audit('chase.sent', 'po_items', null, { who, ids });
    },
    async remindCustomer(who, mails) {
      await queueMany('chase', mails.map((x) => x.draft), true);
      for (const x of mails) await audit('chase.sent', 'po_items', null, { who, ids: x.ids });
    },
    async writeCustomer(po, d) {
      await queue('other', d, true);
      await audit('customer.written', 'purchase_orders', null, { po });
    },
    async logReply(w, date, reason) {
      for (const id of w.ids) await setDueRaw(id, date, reason);
      await audit('chase.replied', 'audit_log', null, { ref: w.id, date: fmt(date) });
    },
    async addVendor(name, email, kind) {
      const key = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const { error } = await db.from('vendors').insert({ tenant_id: tenantId, key, name, email, type: kind === 'box' ? 'carton' : 'label' });
      fail(error);
    },
    async updateSettings(s, renames) {
      await saveSettings(s);
      // A renamed step keeps the ticks already made under its old name.
      for (const r of renames) {
        const { error: e } = await db.from('item_steps').update({ step: r.to }).eq('step', r.from);
        fail(e);
      }
      await audit('settings.updated', 'tenant_settings', null, { renames: renames.length });
    },
    async trustSender(email) {
      const { data, error } = await db.from('tenant_settings').select('settings,updated_at').limit(1).maybeSingle();
      fail(error);
      settingsAt = data?.updated_at ?? null;
      await saveSettings(withSender(setSettings(data?.settings), email));
      await audit('settings.sender', 'tenant_settings', null, {});
    },
    async updateVendor(key, patch) {
      const phone = patch.phone.trim() ? normalizePhone(patch.phone) : null;
      if (patch.phone.trim() && !phone) throw new Error('Enter the phone number with country code, for example 91 98765 43210.');
      const { error } = await db.from('vendors').update({ name: patch.name, email: patch.email || null, phone, active: patch.active, slabs: patch.slabs ?? null, address: patch.address || null, gstin: patch.gstin || null, contact_person: patch.contact || null }).eq('key', key);
      fail(error);
      const { data: rc } = await db.from('rate_cards').select('id').limit(1);
      if (patch.slabs?.length && !rc?.length) {
        // Price label jobs that have no rate yet. Rates already set are left alone.
        const { data: v } = await db.from('vendors').select('id').eq('key', key).single();
        const { data: open } = await db.from('po_items').select('id,qty').eq('assigned_vendor_id', v!.id).is('vendor_rate', null).neq('stage', 'dispatched').is('archived_at', null).limit(500);
        const sl = patch.slabs.slice().sort((a, b) => a.upToQty - b.upToQty);
        await Promise.all((open ?? []).map(async (o: Row) => { const rate = sl.find((s) => Number(o.qty) <= s.upToQty)?.rate; if (rate != null) { const { error: e2 } = await db.from('po_items').update({ vendor_rate: rate }).eq('id', o.id).is('vendor_rate', null); fail(e2); } }));
      }
      await audit('vendor.updated', 'vendors', null, { key, active: patch.active });
    },
    async markInboxDone(id) {
      const { error } = await db.from('email_inbox').update({ processed_at: new Date().toISOString() }).eq('id', id);
      fail(error);
    },
    async fetchPdf(path) {
      const { data, error } = await db.storage.from('pressloop').download(path);
      fail(error);
      return new Uint8Array(await data!.arrayBuffer());
    },
  };

}
