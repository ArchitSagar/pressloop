import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { add, fmt } from './model';
import { getSettings, setSettings } from './settings';
import { todayIso, type Slab, type Draft, type Kind, type Snapshot, type Store, type UItem } from './store';

export const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
export const supabaseKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;
export const liveConfigured = !!(supabaseUrl && supabaseKey);
export const supabase: SupabaseClient | null = liveConfigured ? createClient(supabaseUrl!, supabaseKey!) : null;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const fail = (e: { message: string } | null) => {
  if (e) throw new Error(e.message);
};
const kindOf = (t: string): Kind => (t === 'carton' ? 'box' : 'label');

export async function createLiveStore(db: SupabaseClient): Promise<Store> {
  const { data: mem, error: me } = await db.from('tenant_members').select('tenant_id').limit(1);
  fail(me);
  const tenantId: string | undefined = mem?.[0]?.tenant_id;
  if (!tenantId) throw new Error('Your login is not linked to a business yet.');


  const vendorRows = async () => {
    const { data, error } = await db.from('vendors').select('id,key,name,type,email,active,slabs').is('archived_at', null);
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
  const queueMany = async (kind: string, ds: Draft[], approve: boolean) => {
    if (!ds.length) return [] as string[];
    const { data, error } = await db.from('email_outbox')
      .insert(ds.map((d) => ({ tenant_id: tenantId, kind, to_email: d.to, subject: d.subject, body_html: d.html, status: 'draft' }))).select('id');
    fail(error);
    const ids = (data ?? []).map((r: Row) => r.id as string);
    if (approve) {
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

  return {
    mode: 'live',
    async load(): Promise<Snapshot> {
      const qPo = db
        .from('po_items')
        .select('id,sr_no,qty,po_rate,expected_delivery,is_repeat,assigned_vendor_id,vendor_rate,stage,dispatched_on,remarks,sheet_extra,items(code,description,type,artwork_status,usual_vendor_id),purchase_orders(id,po_number,po_date),quotes(vendor_id,rate,superseded_at)')
        .is('archived_at', null)
        .order('created_at', { ascending: false })
        .limit(2000);
      const qSt = db.from('item_steps').select('po_item_id,step,done_at').not('done_at', 'is', null).limit(10000);
      const qAu = db.from('audit_log').select('id,action,detail,at').in('action', ['chase.sent', 'chase.replied']).order('id', { ascending: false }).limit(300);
      const qDc = db.from('delivery_changes').select('po_item_id,old_date,new_date,reason,changed_at,po_items(items(code),purchase_orders(po_number))').order('changed_at', { ascending: false }).limit(300);
      const qIb = db.from('email_inbox').select('id,kind,from_email,subject,body,attachment_paths,received_at').is('processed_at', null).in('kind', ['po', 'vendor_reply']).order('received_at', { ascending: false }).limit(50);
      const qUs = db.from('items').select('code,usual_vendor_id').not('usual_vendor_id', 'is', null).limit(5000);
      const qSync = db.from('audit_log').select('at,action,detail').in('action', ['sheet.synced', 'sheet.conflict']).order('id', { ascending: false }).limit(30);
      const qAp = db.from('email_outbox').select('id,to_email,subject,body_html,created_at,meta').eq('kind', 'chase').eq('status', 'draft').eq('meta->>auto', 'true').order('created_at', { ascending: false }).limit(50);
      const qLog = db.from('audit_log').select('at,action,detail').in('action', ['chase.auto', 'chase.sent', 'chase.cancelled']).order('id', { ascending: false }).limit(15);
      const qSet = db.from('tenant_settings').select('settings').limit(1).maybeSingle();
      const qQr = db.from('quote_requests').select('vendor_id,po_id,sent_at').not('sent_at', 'is', null).limit(2000);
      const qQ = db.from('quotes').select('vendor_id,received_at,po_items(po_id)').limit(5000);
      const [vsAll, rPo, rSt, rAu, rDc, rIb, rUs, rSync, rQr, rQ, rUser, rSet, rAp, rLog] = await Promise.all([vendorRows(), qPo, qSt, qAu, qDc, qIb, qUs, qSync, qQr, qQ, db.auth.getUser(), qSet, qAp, qLog]);
      setSettings(rSet.error ? null : rSet.data?.settings);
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
          due: r.expected_delivery ?? add(pd, 10), est: !r.expected_delivery, hold: /HOLD/i.test(r.remarks ?? ''),
          delivered: r.stage === 'dispatched' || r.stage === 'cancelled', deliveredOn: r.dispatched_on ?? undefined, rem: r.remarks ?? '', extra: (r.sheet_extra ?? {}) as Record<string, string>,
          quotes: (r.quotes ?? []).filter((q: Row) => !q.superseded_at).map((q: Row) => ({ vendor: byId.get(q.vendor_id) ?? '?', rate: Number(q.rate) })),
        } as UItem;
      });

      const poNo = new Map<string, string>();
      for (const r of data ?? []) poNo.set((r as Row).purchase_orders.id, (r as Row).purchase_orders.po_number);
      const { data: st } = rSt;
      const stepsBy = new Map<string, Record<string, string>>();
      for (const s of st ?? []) { const m = stepsBy.get(s.po_item_id) ?? {}; m[s.step] = String(s.done_at).slice(0, 10); stepsBy.set(s.po_item_id, m); }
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
      const { data: ib } = rIb;
      const { data: us } = rUs;
      const usualByCode = Object.fromEntries((us ?? []).map((r: Row) => [r.code, byId.get(r.usual_vendor_id) ?? '']).filter((x) => x[1]));
      return {
        today: todayIso(),
        vendors: vs.map((v) => ({ key: v.key, name: v.name, kind: kindOf(v.type), email: v.email ?? '' })),
        items, waiting, slips,
        inbox: (ib ?? []).map((m: Row) => ({ id: m.id, kind: m.kind, from: m.from_email ?? '', subject: m.subject ?? '', body: m.body ?? '', path: (m.attachment_paths ?? [])[0] ?? null, receivedAt: m.received_at })),
        syncText: syncs[0]?.at ? 'synced ' + fmtAt(syncs[0].at) : 'not connected yet',
        allVendors: vsAll.map((v) => ({ key: v.key, name: v.name, kind: kindOf(v.type), email: v.email ?? '', active: !!v.active, slabs: (v.slabs ?? undefined) as Slab[] | undefined })),
        sheet: { url: String(syncs.find((s) => s.detail?.url)?.detail?.url ?? ''), last: syncs[0]?.at ? fmtAt(syncs[0].at) : null,
          history: syncs.slice(0, 5).map((s) => ({ at: fmtAt(s.at), rows: Number(s.detail?.rows ?? 0) })),
          conflicts: (rSync.data ?? []).filter((s: Row) => s.action === 'sheet.conflict').map((s: Row) => ({ at: fmtAt(s.at), text: String(s.detail?.text ?? 'A change in the sheet needs a look') })) },
        quoteResp,
        asked: (rQr.data ?? []).map((q) => ({ po: poNo.get(q.po_id) ?? '', vendor: byId.get(q.vendor_id) ?? '' })).filter((a) => a.po && a.vendor),
        settings: getSettings(),
        approvals: rAp.error ? [] : (rAp.data ?? []).map((o: Row) => ({ id: o.id, who: o.meta?.who ?? '', to: o.to_email, subject: o.subject, html: o.body_html, at: fmtAt(o.created_at), ids: (o.meta?.ids ?? []) as string[] })),
        reminderLog: (rLog.data ?? []).map((l: Row) => {
          const n = (l.detail?.ids ?? []).length || l.detail?.count || 0, who = l.detail?.who ?? 'a vendor';
          const text = l.action === 'chase.auto' ? (l.detail?.mode === 'sent' ? `Sent automatically to ${who}: ${n} late item${n === 1 ? '' : 's'}` : `Prepared for your approval: ${who}, ${n} late item${n === 1 ? '' : 's'}`)
            : l.action === 'chase.cancelled' ? `Discarded the reminder to ${who}` : `Sent to ${who}: ${n} item${n === 1 ? '' : 's'}`;
          return { at: fmtAt(l.at), text };
        }),
        account: rUser.data.user?.email ?? '',
        customerName: 'Biodeal',
        usualByCode,
      };
    },

    async importPo(po, rows) {
      // Few round trips on purpose: look up everything once, then insert in bulk.
      let { data: c } = await db.from('customers').select('id').eq('key', 'biodeal').limit(1).maybeSingle();
      if (!c) {
        const r = await db.from('customers').insert({ tenant_id: tenantId, key: 'biodeal', name: 'BIOTEST PHARMACEUTICALS LIMITED', parser: 'biodeal-po-v1' }).select('id').single();
        fail(r.error);
        c = r.data;
      }
      const customerId = c!.id as string;
      const { data: p, error: pe } = await db.from('purchase_orders').insert({ tenant_id: tenantId, customer_id: customerId, po_number: po.poNumber, po_date: po.poDate, parse_warnings: po.warnings }).select('id').single();
      fail(pe);
      const codes = rows.map((r) => r.code);
      const { data: have, error: he } = await db.from('items').select('id,code,usual_vendor_id').eq('customer_id', customerId).in('code', codes);
      fail(he);
      const byCode = new Map((have ?? []).map((x: Row) => [x.code as string, x]));
      const fresh = rows.filter((r) => !byCode.has(r.code));
      if (fresh.length) {
        const { data: ins, error } = await db.from('items').insert(fresh.map((r) => ({ tenant_id: tenantId, customer_id: customerId, code: r.code, type: r.kind === 'box' ? 'carton' : 'label', description: r.desc, artwork_status: r.artworkMissing ? 'missing' : 'ok' }))).select('id,code,usual_vendor_id');
        fail(error);
        (ins ?? []).forEach((x: Row) => byCode.set(x.code, x));
      }
      const missing = rows.filter((r) => r.artworkMissing && byCode.get(r.code) && (have ?? []).some((h: Row) => h.code === r.code)).map((r) => byCode.get(r.code)!.id);
      if (missing.length) await db.from('items').update({ artwork_status: 'missing' }).in('id', missing);
      const vsAll0 = await vendorRows();
      const labelVendor = rows.some((r) => r.kind === 'label') ? await vId('labelworks').catch(() => null) : null;
      const { error } = await db.from('po_items').insert(rows.map((r) => {
        const it = byCode.get(r.code)!;
        const assigned = (it.usual_vendor_id as string | null) ?? (r.kind === 'label' ? labelVendor : null);
        return {
          tenant_id: tenantId, po_id: p!.id, item_id: it.id, sr_no: r.sr, qty: r.qty, po_rate: r.poRate,
          expected_delivery: r.expected, original_delivery: r.expected, is_repeat: r.rep,
          assigned_vendor_id: assigned, vendor_rate: r.kind === 'label' && assigned ? slabFor(vsAll0, assigned, r.qty) : null, stage: assigned ? 'awarded' : 'new',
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
      await queueMany('purchase_order', drafts, true);
      const { error } = await db.from('po_items').update({ stage: 'in_production' }).in('id', ids);
      fail(error);
      await audit('po.sent', 'po_items', null, { po, kind, items: ids.length });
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
      const { error } = await db.from('tenant_settings').upsert({ tenant_id: tenantId, settings: s, updated_at: new Date().toISOString() }, { onConflict: 'tenant_id' });
      fail(error);
      // A renamed step keeps the ticks already made under its old name.
      for (const r of renames) {
        const { error: e } = await db.from('item_steps').update({ step: r.to }).eq('step', r.from);
        fail(e);
      }
      await audit('settings.updated', 'tenant_settings', null, { renames: renames.length });
    },
    async updateVendor(key, patch) {
      const { error } = await db.from('vendors').update({ name: patch.name, email: patch.email || null, active: patch.active, slabs: patch.slabs ?? null }).eq('key', key);
      fail(error);
      if (patch.slabs?.length) {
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
