import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Choice, Select } from './controls';
import { CalendarClock, ChevronRight, SlidersHorizontal, Search, ArrowLeft, ArrowRight, BellRing, MessageSquareReply, Save as SaveI, X as XI, Check, Clock3, FilePlus2, FileSearch, FileUp, Mail, PenLine, Plus, Send as SendI, Share2, Truck, Award as AwardI } from 'lucide-react';
import { getSettings } from './settings';
import { InstallCard } from './notify';
import { OutboxCard } from './outbox';
import { LabelReview, PoRateCheck, rateGaps, reviewPrices } from './labels';
import { MailReview, mailTodos } from './mails';
import { rateProgress } from './model';
import { daysLate, isRepeat, parsePoPdf, parseVendorReply, classifyItem, validateConfig, type ParsedPo } from '@pressloop/core';
import { stuckOf } from './tracker';
import cfgRaw from '../../../config/tenants/demo.json';
import type { Ctx } from './ctx';
import { add, fmt, KN, type Job } from './model';
import { Dlg, ItemPill, Num, PoCard, PoPill, Pill, Sheet, Skeleton, Stepper, still, whoTxt } from './ui';
import { REASONS, type ImportRow, type InboxMail, type UItem } from './store';

const cfg = validateConfig(cfgRaw);
const BTN_ICON: Record<string, ReactNode> = {
  'Open Inbox': <FileSearch size={18} />, 'Draft Gmail reminder': <BellRing size={18} />, 'Open PO': <ArrowRight size={18} />,
  'Send quote requests': <SendI size={18} />, 'Check vendor replies': <Mail size={18} />, 'Review rates and choose vendors': <AwardI size={18} />, 'Choose vendors': <AwardI size={18} />, 'Choose vendors now': <AwardI size={18} />, 'Review and approve': <Check size={18} />,
  'Check and send again': <SendI size={18} />, 'Set label rates': <PenLine size={18} />, 'Change label details': <PenLine size={18} />,
  'Mark artwork received': <Check size={18} />, 'Record delivery': <Truck size={18} />, 'Add a vendor': <Plus size={18} />, 'Demo: simulate vendor replies': <Mail size={18} />,
};
const iconFor = (t: string): ReactNode => BTN_ICON[t] ?? (t.startsWith('Send PO') ? <SendI size={18} /> : null);
const TODO_ICON: Record<string, ReactNode> = { '✉': <Mail size={18} />, '✎': <PenLine size={18} />, '⏰': <BellRing size={18} /> };
const bar = (rows: [string, number][], col?: string) => {
  const mx = Math.max(1, ...rows.map((r) => r[1]));
  return rows.map((r) => (
    <div className="bar" key={r[0]}><span className="lbl">{r[0]}</span><span className="trk"><span className="fill" style={{ '--k': Math.max(0.01, r[1] / mx), background: col } as React.CSSProperties} /></span><span className="n">{r[1]}</span></div>
  ));
};

/* ---------- Delays: what is late, by how many days, and why ---------- */

const NO_REASON = 'No reason logged';
export interface LateRow { i: UItem; d: number; reason: string | null; cat: string; stuck: string; vname: string; chase: string | null }

/** Every open, late item with its latest logged reason, worst first. */
export function lateRows(snap: Ctx['snap'], m: Ctx['m']): LateRow[] {
  const last = new Map<string, string>();
  [...snap.slips].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    .forEach((s) => { if (s.reason && s.reason !== 'No reason given') last.set(s.po + '|' + s.code, s.reason); });
  return snap.items.filter((i) => !i.delivered && !i.hold).map((i) => {
    const d = daysLate(i.due, snap.today);
    const reason = last.get(i.po + '|' + i.code) ?? null;
    const cat = reason ? (REASONS.find((r) => reason.startsWith(r)) ?? 'Other') : NO_REASON;
    const chase = i.artworkMissing ? 'biodeal' : i.vendor;
    return { i, d, reason, cat, stuck: stuckOf(i), vname: m.vname(i.vendor), chase };
  }).filter((r) => r.d > 0).sort((a, b) => b.d - a.d || (a.i.po < b.i.po ? -1 : 1));
}

function ReasonDlg({ c, i, onClose }: { c: Ctx; i: UItem; onClose: () => void }) {
  const [r, setR] = useState(''), [n, setN] = useState('');
  const save = () => { onClose(); void c.run(() => c.store.setDue(i.id, i.due, [r, n.trim()].filter(Boolean).join(': ')), `Reason saved for ${i.code}.`); };
  return (
    <Dlg title={`Why is ${i.code} late?`} onClose={onClose} foot={<><button className="btn" onClick={onClose}><XI size={18} aria-hidden="true" />Cancel</button><button className="btn pri" disabled={!r} title={r ? undefined : 'Pick a reason first'} onClick={save}><Check size={18} aria-hidden="true" />Save reason</button></>}>
      <p className="mut">PO {i.po} · due {fmt(i.due)}. The date stays the same.</p>
      <label id="rsl">Reason</label><Choice label="Reason" value={r} options={REASONS.map((x) => ({ value: x, label: x }))} onChange={setR} />
      <label htmlFor="rsn">Note (optional)</label><input id="rsn" type="text" value={n} onChange={(e) => setN(e.target.value)} placeholder="For example: board shortage at the mill" />
    </Dlg>
  );
}

function Delays({ c }: { c: Ctx }) {
  const { snap, m } = c;
  const all = useMemo(() => lateRows(snap, m), [snap, m]);
  const [kind, setKind] = useState<'all' | 'box' | 'label'>('all');
  const [vendor, setVendor] = useState('all');
  const [reason, setReason] = useState('all');
  const [more, setMore] = useState(false);
  const [why, setWhy] = useState<UItem | null>(null);
  const rows = all.filter((r) => (kind === 'all' || r.i.kind === kind) && (vendor === 'all' || r.i.vendor === vendor) && (reason === 'all' || r.cat === reason));
  const byReason = [...all.reduce((mp, r) => mp.set(r.cat, (mp.get(r.cat) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]);
  const vendors = [...new Set(all.map((r) => r.i.vendor).filter(Boolean))] as string[];
  const worst = all[0];
  const LIMIT = 8;
  const shown = more ? rows : rows.slice(0, LIMIT);
  const chip = (v: typeof kind, t: string) => <button key={v} className="chip" aria-pressed={kind === v} onClick={() => setKind(v)}>{t}</button>;
  if (!all.length) return (
    <section className="delays" id="delays" aria-labelledby="dlh">
      <h2 id="dlh" tabIndex={-1}>Delays</h2>
      <p className="dl-clear"><Check size={18} aria-hidden="true" />Nothing is late today. Every open item is on or before its date.</p>
    </section>
  );
  return (
    <section className="delays" id="delays" aria-labelledby="dlh">
      <div className="dl-head">
        <h2 id="dlh" tabIndex={-1}>Delays</h2>
        <div className="dl-sum" role="group" aria-label="Delay summary">
          <div className="dl-stat"><b className="tn late-t"><Num n={all.length} /></b><span>item{all.length === 1 ? '' : 's'} late</span></div>
          {worst && <div className="dl-stat"><b className="tn"><Num n={worst.d} /><small>d</small></b><span>worst, {worst.i.code}</span></div>}
          <div className="dl-why"><span className="mut sm">By reason</span>
            <div className="dl-reasons">{byReason.map(([k, n]) => (
              <button key={k} className={`rchip ${k === NO_REASON ? 'none' : ''}`} aria-pressed={reason === k} onClick={() => setReason(reason === k ? 'all' : k)}>{k}<b className="tn">{n}</b></button>))}</div>
          </div>
        </div>
      </div>
      <div className="dl-filters">
        <div className="filters" role="group" aria-label="Type">{chip('all', 'All')}{chip('box', 'Cartons')}{chip('label', 'Labels')}</div>
        <div className="dl-sels">
          <Select label="Vendor" className="vsel" value={vendor} onChange={setVendor} icon={<Truck size={16} aria-hidden="true" />}
            options={[{ value: 'all', label: 'All vendors' }, ...vendors.map((v) => ({ value: v, label: m.vname(v) }))]} />
          <Select label="Reason" className="vsel rsel" value={reason} onChange={setReason} icon={<MessageSquareReply size={16} aria-hidden="true" />}
            options={[{ value: 'all', label: 'All reasons' }, ...byReason.map(([k, n]) => ({ value: k, label: `${k} (${n})` }))]} />
        </div>
      </div>
      {rows.length ? <ol className="dl-list" aria-label="Late items, worst first">
        {shown.map((r, n) => {
          const { i } = r;
          return (
            <li className="dl-row" key={i.id} style={{ '--i': Math.min(n, 6) } as React.CSSProperties}>
              <div className="dl-days" aria-label={`${r.d} day${r.d === 1 ? '' : 's'} late`}><b className="tn">{r.d}</b><span>day{r.d === 1 ? '' : 's'} late</span></div>
              <div className="dl-main">
                <p className="dl-t"><button className="dl-code" onClick={() => c.go('po', i.po)} aria-label={`Open PO ${i.po} for ${i.code}`}>{i.code}</button><span className="dl-desc">{i.desc}</span></p>
                <p className="dl-meta tn"><span>{i.po}</span><span>{r.vname || 'No vendor yet'}</span><span>Due {fmt(i.due)}{i.est ? ' (est.)' : ''}</span><span className="dl-kind">{i.kind === 'box' ? 'Carton' : 'Label'}</span></p>
                <p className="dl-why2"><span className="dl-stuck"><Clock3 size={14} aria-hidden="true" />{r.stuck}</span>
                  {r.reason ? <span className="dl-rsn">{r.reason}</span>
                    : <span className="dl-none">{NO_REASON}<button className="link" onClick={() => setWhy(i)}><Plus size={14} aria-hidden="true" />Add reason</button></span>}</p>
              </div>
              <div className="dl-act">
                {r.chase ? <button className="btn sm" onClick={() => c.dlg({ t: 'remind', who: r.chase!, po: r.chase === 'biodeal' ? undefined : i.po })} aria-label={`Chase ${r.chase === 'biodeal' ? 'Biodeal' : r.vname} about ${i.code}`}><BellRing size={16} aria-hidden="true" />Chase {r.chase === 'biodeal' ? 'Biodeal' : 'vendor'}</button>
                  : <button className="btn sm" onClick={() => c.go('po', i.po)}><ArrowRight size={16} aria-hidden="true" />Open PO</button>}
                <button className="btn sm" onClick={() => c.dlg({ t: 'date', id: i.id })} aria-label={`Change date for ${i.code}`}><CalendarClock size={16} aria-hidden="true" />Change date</button>
              </div>
            </li>
          );
        })}
      </ol> : <p className="dl-clear mut">No late items match these filters. <button className="link" onClick={() => { setKind('all'); setVendor('all'); setReason('all'); }}>Clear filters</button></p>}
      {rows.length > LIMIT && <button className="btn sm dl-more" onClick={() => setMore(!more)}>{more ? 'Show fewer' : `Show all ${rows.length} late items`}</button>}
      {why && <ReasonDlg c={c} i={why} onClose={() => setWhy(null)} />}
    </section>
  );
}

export function Today({ c }: { c: Ctx }) {
  const { snap, m } = c;
  const P = m.pos;
  const op = P.filter((p) => p.st !== 'done');
  const late = op.filter((p) => p.st === 'late'), soon = op.filter((p) => p.st === 'soon');
  const bio = op.filter((p) => p.bio), you = op.filter((p) => p.you);
  const worst = [...late].sort((a, b) => b.late - a.late)[0];
  const poMails = mailTodos(snap.inbox, c.mails, snap.customerName);
  const todo: { ic: string; e: string; t: string; s: string; b: string; pri: number; run: () => void; primary?: boolean }[] = [];
  poMails.forEach((x) => todo.push({ ic: 'biodeal', e: '✉', t: x.t, s: x.s, b: 'Open Inbox', pri: 3, primary: true, run: () => c.go('inbox') }));
  P.forEach((p) => p.jobs.forEach((j) => {
    if (j.who === 'you') { const rp = j.act === 'award' ? rateProgress(snap, p.id) : null; const wait = !!rp && !rp.ready; todo.push({ ic: 'you', e: '✎', t: wait ? `${p.id} · ${KN[j.kind]}: ${rp!.got} of ${rp!.total} vendors' rates in` : `${p.id} · ${KN[j.kind]}: ${j.msg}`, s: wait ? `${rp!.pending ? `${rp!.pending} reply${rp!.pending === 1 ? '' : 's'} to review in the Inbox. ` : ''}${rp!.waiting.length ? `Waiting on ${rp!.waiting.map((k) => m.vname(k)).join(', ')}. ` : ''}You can choose now without waiting.` : `${j.open.length} items` + (j.late ? ` · ${j.late} days late` : ''), b: j.act === 'award' ? (wait ? 'Choose vendors now' : 'Choose vendors') : 'Open PO', pri: j.act === 'award' && !wait ? 2 : j.late ? 1 : 0, primary: j.act === 'award' && !wait, run: () => j.act === 'award' ? c.dlg({ t: 'award', po: p.id }) : c.go('po', p.id) }); }
  }));
  const byV: Record<string, { pos: Set<string>; w: number; ids: string[] }> = {};
  P.forEach((p) => p.jobs.forEach((j) => {
    if (j.who === 'vendor' && j.late > 0) j.open.forEach((i) => {
      if (i.delivered || i.hold || m.days(i.due) <= getSettings().reminders.graceDays || !i.vendor) return;
      const o = (byV[i.vendor] ??= { pos: new Set(), w: 0, ids: [] });
      o.pos.add(p.id); o.ids.push(i.id); o.w = Math.max(o.w, m.days(i.due));
    });
  }));
  Object.entries(byV).forEach(([v, o]) => {
    if (snap.waiting.some((w) => w.who === m.vname(v))) return;
    todo.push({ ic: 'bad', e: '⏰', t: `Chase ${m.vname(v)}: ${o.pos.size} PO${o.pos.size > 1 ? 's are' : ' is'} late, worst ${o.w} days`, s: 'Gmail reminder is ready to review', b: 'Draft Gmail reminder', pri: 2, primary: true, run: () => c.dlg({ t: 'remind', who: v }) });
  });
  (snap.approvals ?? []).forEach((a) => todo.push({ ic: 'bad', e: '⏰', t: `Approve reminder to ${a.who}: ${a.ids.length} late item${a.ids.length === 1 ? '' : 's'}`, s: `Prepared automatically ${a.at}. Nothing is sent until you approve.`, b: 'Review and approve', pri: 4, primary: true, run: () => c.dlg({ t: 'approve', id: a.id }) }));
  const bl = P.filter((p) => p.op.some((j) => j.who === 'biodeal' && (j.late > 0 || p.st === 'late')));
  if (bl.length) todo.push({ ic: 'biodeal', e: '✉', t: `Remind Biodeal: artwork pending on ${bl.length} PO${bl.length > 1 ? 's' : ''}`, s: 'Late POs held up by Biodeal', b: 'Draft Gmail reminder', pri: 1, primary: true, run: () => c.dlg({ t: 'remind', who: 'biodeal' }) });
  snap.failedMail.forEach((f) => todo.push({ ic: 'bad', e: '✉', t: `Email to ${f.to} did not go out`, s: `${f.subject} · ${f.error}`, b: 'Check and send again', pri: 6, primary: true, run: () => c.dlg({ t: 'failed', id: f.id }) }));
  todo.sort((a, b) => b.pri - a.pri);
  const next7 = op.filter((p) => p.due && p.dd >= 0 && p.dd <= 7).sort((a, b) => a.dd - b.dd).slice(0, 6);
  const goto = (st: string) => { c.setFlt({ q: '', type: 'all', st }); c.go('pos'); };
  // POs late jumps to the Delays list on this page: it already shows every late item, worst first, with the reason.
  const toDelays = () => {
    const el = document.getElementById('delays');
    el?.scrollIntoView({ block: 'start', behavior: still() ? 'auto' : 'smooth' });
    el?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
  };
  const kpis: [string, number, string, string, string, () => void][] = [
    ['open', op.length, 'Open POs', 'k-neutral', 'Opens the PO list', () => goto('open')],
    ['late', late.length, 'POs late', 'k-late', 'Jumps to Delays on this page', toDelays],
    ['soon', soon.length, 'Due in 3 days', 'k-soon', 'Opens POs due in 3 days', () => goto('soon')],
    ['bio', bio.length, 'Waiting on Biodeal', 'k-neutral', 'Opens POs waiting on Biodeal', () => goto('bio')],
    ['you', you.length, 'Waiting on you', 'k-you', 'Opens POs waiting on you', () => goto('you')],
  ];
  const heading = new Date(snap.today + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const chases = (() => { const g = new Map<string, { w: (typeof snap.waiting)[number]; n: number }>(); snap.waiting.forEach((w) => { const k = w.who + '|' + [...w.ids].sort().join(','); const e = g.get(k); if (e) e.n++; else g.set(k, { w, n: 1 }); }); return [...g.values()]; })();
  return (
    <>
      <header className="pagehead">
        <h1>{heading}</h1>
        <p className="sub">{late.length ? `${late.length} PO${late.length === 1 ? ' is' : 's are'} late${worst ? `, ${worst.id} is the oldest at ${worst.late} days` : ''}.` : 'Nothing is late today.'} {you.length === 0 ? 'Nothing needs a step from you.' : you.length === 1 ? '1 PO needs a step from you.' : `${you.length} POs need a step from you.`}</p>
      </header>
      <InstallCard />
      <OutboxCard c={c} />
      <Delays c={c} />
      <nav className="kpis" aria-label="Open POs at a glance">
        {kpis.map(([k, n, label, tone, hint, run]) => (
          <button key={k} type="button" className={`kpi ${tone} ${n > 0 ? 'has' : 'zero'}`} onClick={run} aria-describedby={`kh-${k}`}>
            <span className="kpi-in">
              <span className="kpi-n tn"><Num n={n} /></span>
              <span className="kpi-l">{label}</span>
            </span>
            <ChevronRight size={16} aria-hidden="true" className="kpi-go" />
            <span id={`kh-${k}`} className="sr">{hint}</span>
          </button>))}
      </nav>
      <section><h2>Do now</h2><div className="list">
        {todo.length ? todo.slice(0, 9).map((t, k) => (
          <div className="todo" key={k} style={{ '--i': Math.min(k, 6) } as React.CSSProperties}><span className={`ic ${t.ic}`} aria-hidden="true">{TODO_ICON[t.e] ?? <Check size={18} />}</span><div className="grow"><p><b>{t.t}</b></p><small>{t.s}</small></div><button className={`btn ${t.primary ? 'pri' : ''}`} onClick={t.run}>{iconFor(t.b)}{t.b}</button></div>
        )) : <p className="empty">Nothing needs you right now.</p>}
      </div></section>
      <section><h2>Waiting for replies</h2>
        {chases.length ? <div className="list">{chases.map(({ w, n }, k) => (
          <div className="todo" key={w.id} style={{ '--i': Math.min(k, 6) } as React.CSSProperties}><span className="ic vendor" aria-hidden="true"><Clock3 size={18} /></span><div className="grow"><p><b>{w.who}</b> was chased {n > 1 ? `${n} times, last ${w.at}` : w.at}</p><small>{w.ids.length} item{w.ids.length === 1 ? '' : 's'} · no reply yet</small></div>{w.ids.length > 0 && <button className="btn" onClick={() => c.dlg({ t: 'reply', w })}><MessageSquareReply size={18} aria-hidden="true" />Log reply</button>}</div>
        ))}</div> : <p className="empty">No open chases. Reminders you send appear here until a vendor replies.</p>}
      </section>
      <section><h2>Due in the next 7 days</h2>
        {next7.length ? <div className="pocards">{next7.map((p) => <PoCard key={p.id} p={p} m={m} onOpen={(id) => c.go('po', id)} />)}</div> : <p className="empty">No POs due this week.</p>}
      </section>
    </>
  );
}

const PO_STATUS: [string, string][] = [['open', 'All open'], ['late', 'Late'], ['soon', 'Due in 3 days'], ['bio', 'Waiting on Biodeal'], ['you', 'Waiting on you'], ['done', 'Delivered']];
const PO_TYPE: ['all' | 'box' | 'label', string][] = [['all', 'All'], ['box', 'Cartons'], ['label', 'Labels']];
const poMatches = (p: Ctx['m']['pos'][number], st: string) => {
  if (st === 'open') return p.st !== 'done';
  if (st === 'late') return p.st === 'late';
  if (st === 'soon') return p.st === 'soon';
  if (st === 'bio') return p.st !== 'done' && p.bio;
  if (st === 'you') return p.st !== 'done' && p.you;
  if (st === 'done') return p.st === 'done';
  return true;
};

/** Phone: the status filters live in a bottom sheet. The choice applies on Apply, so a stray tap changes nothing. */
function PoFilterSheet({ c, base, onClose }: { c: Ctx; base: Ctx['m']['pos']; onClose: () => void }) {
  const [st, setSt] = useState(c.flt.st);
  return (
    <Sheet title="Filter POs" onClose={onClose} foot={(close) => <>
      <button type="button" className="btn" onClick={() => close(() => c.setFlt({ ...c.flt, st: 'open' }))}><XI size={18} aria-hidden="true" />Clear</button>
      <button type="button" className="btn pri" onClick={() => close(() => c.setFlt({ ...c.flt, st }))}><Check size={18} aria-hidden="true" />Apply</button>
    </>}>
      <fieldset className="optlist">
        <legend className="sr">Show</legend>
        {PO_STATUS.map(([v, t]) => (
          <label key={v} className="opt">
            <input type="radio" name="post" value={v} checked={st === v} onChange={() => setSt(v)} />
            <span className="opt-dot" aria-hidden="true" />
            <span className="opt-t">{t}</span>
            <span className="opt-n tn">{base.filter((p) => poMatches(p, v)).length}</span>
          </label>))}
      </fieldset>
    </Sheet>
  );
}

export function POs({ c }: { c: Ctx }) {
  const f = c.flt;
  const [sheet, setSheet] = useState(false);
  const base = c.m.pos.filter((p) => {
    if (f.q && !(p.id + ' ' + p.items.map((i) => i.code + ' ' + i.desc).join(' ')).toLowerCase().includes(f.q.toLowerCase())) return false;
    return f.type === 'all' || p.jobs.some((j) => j.kind === f.type);
  });
  const P = base.filter((p) => poMatches(p, f.st)).sort((a, b) => (b.late - a.late) || ((a.due ?? 'z') < (b.due ?? 'z') ? -1 : 1));
  const chip = (g: 'type' | 'st', v: string, t: string) => (
    <button key={v} type="button" className="chip" aria-pressed={f[g] === v} onClick={() => c.setFlt({ ...f, [g]: v })}>{t}</button>
  );
  const active = f.st !== 'open' ? 1 : 0;
  const stLabel = PO_STATUS.find(([v]) => v === f.st)?.[1] ?? 'All open';
  return (
    <>
      <header className="pagehead po-head"><h1>POs</h1><p className="sub">Most urgent first.</p></header>
      <label htmlFor="q" className="sr">Search POs</label>
      <div className="sbox"><Search size={18} aria-hidden="true" /><input id="q" type="search" placeholder="PO number, item code or product" value={f.q} autoComplete="off" onChange={(e) => c.setFlt({ ...f, q: e.target.value })} /></div>
      <div className="po-desk">
        <div className="filters" role="group" aria-label="Type">{PO_TYPE.map(([v, t]) => chip('type', v, t))}</div>
        <div className="filters" role="group" aria-label="Status">{PO_STATUS.map(([v, t]) => chip('st', v, t))}</div>
      </div>
      <div className="po-mob">
        <div className="seg full" role="group" aria-label="Type">{PO_TYPE.map(([v, t]) => <button key={v} type="button" aria-pressed={f.type === v} onClick={() => c.setFlt({ ...f, type: v })}>{t}</button>)}</div>
        <button type="button" className={`btn fbtn ${active ? 'on' : ''}`} aria-haspopup="dialog" aria-expanded={sheet} onClick={() => setSheet(true)}>
          <SlidersHorizontal size={18} aria-hidden="true" />Filters{active > 0 && <span className="fcount tn" aria-hidden="true">{active}</span>}<span className="sr">{active ? `, ${active} on: ${stLabel}` : ', none on'}</span>
        </button>
      </div>
      <p className="po-count mut" aria-live="polite">
        <span className="tn">{P.length} PO{P.length === 1 ? '' : 's'}</span>
        {active > 0 && <span className="po-flt">{stLabel}<button type="button" className="link" onClick={() => c.setFlt({ ...f, st: 'open' })}>Clear<span className="sr"> the {stLabel} filter</span></button></span>}
      </p>
      {P.length ? <div className="pocards">{P.map((p) => <PoCard key={p.id} p={p} m={c.m} onOpen={(id) => c.go('po', id)} />)}</div> : <div className="card empty">No POs match. Clear the search or pick another filter.</div>}
      {sheet && <PoFilterSheet c={c} base={base} onClose={() => setSheet(false)} />}
    </>
  );
}

function JobButtons({ c, j }: { c: Ctx; j: Job }) {
  const B = (t: string, run: () => void, pri?: boolean) => <button key={t} className={`btn ${pri ? 'pri' : ''}`} onClick={run}>{iconFor(t)}{t}</button>;
  const out: ReactNode[] = [];
  if (j.act === 'quote') out.push(B('Send quote requests', () => c.dlg({ t: 'quote', po: j.po }), true));
  if (j.act === 'simrates') out.push(c.store.simulateReplies
    ? B('Demo: simulate vendor replies', () => void c.run(async () => { await c.store.simulateReplies!(j.po); c.go('inbox'); }, '3 vendors replied. Two rates need a check.'), true)
    : B('Check vendor replies', () => c.go('inbox'), true));
  if (j.act === 'award') {
    const rp = rateProgress(c.snap, j.po);
    if (!rp.ready) out.push(<p key="rp" className="mut sm" style={{ flexBasis: '100%', margin: 0 }}>{rp.got} of {rp.total} vendors' rates in{rp.waiting.length ? `. Waiting on ${rp.waiting.map((k) => c.m.vname(k)).join(', ')}` : ''}{rp.pending ? `. ${rp.pending} repl${rp.pending === 1 ? 'y' : 'ies'} to review in the Inbox` : ''}.</p>);
    out.push(B(rp.ready ? 'Review rates and choose vendors' : 'Choose vendors now', () => c.dlg({ t: 'award', po: j.po }), rp.ready));
  }
  if (j.act === 'art') out.push(B('Mark artwork received', () => void c.run(() => c.store.markArtwork(j.open.filter((i) => i.artworkMissing).map((i) => i.id)), 'Artwork marked received.'), true));
  if (j.act === 'rates') out.push(B('Set label rates', () => c.dlg({ t: 'labelRates', po: j.po }), true));
  if (j.act === 'sendpo') out.push(B(j.kind === 'box' ? 'Send PO to vendors' : 'Send PO to ' + (c.m.vname(j.open[0]?.vendor ?? null) || 'vendor'), () => c.dlg({ t: 'send', po: j.po, kind: j.kind }), true));
  if (j.act === 'sendpo' && j.kind === 'label') out.push(B('Change label details', () => c.dlg({ t: 'labelRates', po: j.po })));
  if (j.kind === 'label' && j.who !== 'done' && rateGaps(j.items).length) out.push(B('Write to Biodeal about rates', () => c.dlg({ t: 'rateMail', po: j.po })));
  if (j.who === 'biodeal') out.push(B('Draft Gmail reminder', () => c.dlg({ t: 'remind', who: 'biodeal' })));
  if (j.who === 'vendor' && j.phase === 'running' && j.late > 0 && j.open[0]?.vendor) out.push(B('Draft Gmail reminder', () => c.dlg({ t: 'remind', who: j.open[0]!.vendor!, po: j.po }), true));
  const early = j.act === 'art' || j.act === 'sendpo';
  if (j.phase === 'running' && j.who !== 'done' && !early) out.push(B('Record delivery', () => c.dlg({ t: 'deliver', po: j.po, kind: j.kind })));
  return <>{out}</>;
}

export function PoPage({ c }: { c: Ctx }) {
  const { m, snap } = c;
  const its = snap.items.filter((i) => i.po === c.poId);
  if (!its.length) return <><div className="card empty">PO not found.</div></>;
  const p = m.poInfo(c.poId!, its);
  const hist = snap.slips.filter((s) => s.po === c.poId);
  return (
    <>
      <div className="row" style={{ marginBottom: 6 }}><h1>{p.id}</h1><PoPill p={p} /></div>
      <p className="sub">Biodeal · received {fmt(p.pd)} · {its.length} items · due {fmt(p.due)}{p.est ? ' (estimated, the PO had no date)' : ' (from PO)'}</p>
      {p.jobs.map((j) => (
        <section className="card" key={j.key}>
          <div className="row" style={{ justifyContent: 'space-between' }}><h2>{KN[j.kind]} <span className="mut" style={{ fontWeight: 400, fontSize: 15 }}>· {j.items.length} items</span></h2><Pill cls={j.who === 'you' ? 'p-new' : j.who === 'biodeal' ? 'p-info' : j.who === 'done' ? 'p-done' : 'p-soon'}>{j.who === 'done' ? 'Done' : 'Now with: ' + whoTxt(j)}</Pill></div>
          <p style={{ margin: '8px 0 12px' }}><b>{j.msg}</b>{j.late ? <span className="flag"> · {j.late} days late</span> : null}</p>
          <Stepper j={j} mode="full" m={m} />
          <div className="row" style={{ margin: '14px 0' }}><JobButtons c={c} j={j} /></div>
          <table className="resp" style={{ marginTop: 6 }}>
            <thead><tr><th>Item</th><th className="num">Qty</th><th>Vendor</th><th>Due</th><th>Status</th></tr></thead>
            <tbody>{j.items.map((i) => (
              <tr key={i.id}>
                <td><b>{i.code}</b> <span className={`pill ${i.rep ? 'p-rep' : 'p-new'}`}>{i.rep ? 'Repeat' : 'New'}</span><small>{i.desc}</small>{i.kind === 'label' && <small>{i.paper ? `${i.paper} · ` : ''}PO rate ₹{i.poRate} · vendor {i.vendorRate == null ? 'not set' : `₹${i.vendorRate}`}</small>}{i.kind === 'label' && !i.delivered && <PoRateCheck qty={i.qty} poRate={i.poRate} cardRate={i.cardRate ?? null} vendorRate={i.vendorRate} />}{i.rem && <small>Note: {i.rem}</small>}</td>
                <td className="num" data-l="Qty">{i.qty.toLocaleString('en-IN')}</td>
                <td data-l="Vendor">{m.vname(i.vendor) || 'Not chosen yet'}</td>
                <td data-l="Due"><div className="duecell">{fmt(i.due)}{i.est ? ' (est.)' : ''} {!i.delivered && <button className="btn sm" aria-label={`Change due date for ${i.code}`} onClick={() => c.dlg({ t: 'date', id: i.id })}><CalendarClock size={16} aria-hidden="true" />Change</button>}</div></td>
                <td data-l="Status"><ItemPill i={i} m={m} /></td>
              </tr>))}</tbody>
          </table>
        </section>
      ))}
      <section className="card"><h2>History</h2>{hist.length ? <ul className="hist">{hist.map((s, k) => <li key={k}>{fmt(s.at)}: {s.code} moved from {fmt(s.from)} to {fmt(s.to)}. Reason: {s.reason}</li>)}</ul> : <p className="mut">No date changes or reminders yet.</p>}</section>
    </>
  );
}

/** Review of one PO PDF next to what was read from it. */
function PoReview({ c, bytes, label, onDone, parsed, messageId }: { c: Ctx; bytes: Uint8Array; label: string; onDone: () => Promise<void> | void; parsed?: ParsedPo; messageId?: string }) {
  const [po, setPo] = useState<ParsedPo | null>(parsed ?? null);
  const [err, setErr] = useState('');
  const [picked, setPicked] = useState<Record<number, string>>({}), [reps, setReps] = useState<Record<string, boolean>>({});
  const url = useMemo(() => URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/pdf' })), [bytes]);
  useEffect(() => { if (!parsed) parsePoPdf(cfg.customer.parser, bytes).then(setPo).catch((e) => setErr(String(e.message ?? e))); return () => URL.revokeObjectURL(url); }, [bytes, url, parsed]);
  if (err) return <section className="card"><div className="note"><b>Could not read this PDF.</b> {err} <a className="plink" href={url} target="_blank" rel="noreferrer">Open the PDF</a></div></section>;
  if (!po) return <section className="card"><Skeleton label={`Reading ${label}`} lines={4} /></section>;
  const usual = c.snap.usualByCode;
  const rows: ImportRow[] = po.items.map((i) => {
    const kind = classifyItem(i.code, cfg) === 'label' ? 'label' : 'box';
    // A label the vendor printed before this app was used is marked as repeat by hand.
    const rep = (kind === 'label' ? reps[i.code] : undefined) ?? isRepeat(i.code, usual);
    return { code: i.code, desc: i.description, qty: i.qty, poRate: i.poRate, expected: i.deliveryDate, kind, sr: i.srNo, rep, artworkMissing: !rep && kind === 'box' };
  });
  const prices = reviewPrices(c, rows.filter((r) => r.kind === 'label'), picked);
  const priced = rows.map((r) => { const p = prices[r.sr]; return r.kind === 'label' && p ? { ...r, paper: p.paper, vendorRate: p.vendor, cardRate: p.customer } : r; });
  const box = rows.filter((r) => r.kind === 'box'), lab = rows.filter((r) => r.kind === 'label');
  const exists = c.snap.items.some((i) => i.po === po.poNumber);
  const goes = (r: ImportRow) => r.kind === 'box' && getSettings().labelsOnly ? 'On hold' : r.kind === 'label' ? `${c.m.vname((c.snap.vendors.find((v) => v.key === usual[r.code]) ?? c.snap.vendors.find((v) => v.kind === 'label'))?.key ?? null) || 'No label vendor yet'} (fixed rate)` : r.rep ? `${c.m.vname(usual[r.code] ?? null) || 'usual vendor'} (usual vendor)` : 'All vendors for a quote';
  const due = rows.map((r) => r.expected).filter(Boolean).sort()[0] ?? null;
  return (
    <section className="card">
      <div className="row" style={{ justifyContent: 'space-between' }}><h2>New PO {po.poNumber}</h2>{po.warnings.length ? <Pill cls="p-soon">Check before creating</Pill> : <Pill cls="p-ok">Totals match the PDF</Pill>}</div>
      <p className="mut">{label} · due {fmt(due)} · {rows.length} items: {box.length} cartons ({box.filter((r) => r.rep).length} repeat, {box.filter((r) => !r.rep).length} new) and {lab.length} labels ({lab.filter((r) => r.rep).length} repeat, {lab.filter((r) => !r.rep).length} new)</p>
      {po.warnings.length > 0 && <div className="note" style={{ margin: '8px 0' }}><b>Total does not match or a row was unclear.</b> {po.warnings.join(' · ')}. Open the PDF to check before creating the PO.</div>}
      {exists && <div className="note" style={{ margin: '8px 0' }}><b>PO {po.poNumber} already exists.</b> It cannot be created twice.</div>}
      <div className="split"><div><iframe className="pdfview" title={`PDF ${po.poNumber}`} src={url} /><p><a className="plink" href={url} target="_blank" rel="noreferrer">Open the PDF in a new tab</a></p></div>
        <div style={{ overflow: 'auto', maxHeight: '60vh' }} tabIndex={0} role="region" aria-label="Items in this PO"><table className="resp"><thead><tr><th>Item</th><th className="num">Qty</th><th>Goes to</th></tr></thead><tbody>
          {rows.map((r) => <tr key={r.sr}><td><b>{r.code}</b> <span className={`pill ${r.rep ? 'p-rep' : 'p-new'}`}>{r.rep ? 'Repeat' : 'New'}</span><small>{r.desc}</small></td><td className="num" data-l="Qty">{r.qty.toLocaleString('en-IN')}</td><td data-l="Goes to">{goes(r)}</td></tr>)}
        </tbody></table></div></div>
      {lab.length > 0 && <LabelReview c={c} rows={lab} prices={prices} setPicked={setPicked} setReps={setReps} />}
      <div className="row" style={{ marginTop: 14 }}><button className="btn pri" disabled={exists || !rows.length || !po.poNumber} onClick={() => void c.run(async () => { await c.store.importPo(po, priced, messageId); await onDone(); c.go('po', po.poNumber); }, `PO ${po.poNumber} created: ${box.length} cartons and ${lab.length} labels.`)}><FilePlus2 size={18} aria-hidden="true" />Create PO and split into cartons and labels</button></div>
    </section>
  );
}

function VendorReply({ c, mail }: { c: Ctx; mail: InboxMail }) {
  const boxVendors = c.snap.vendors.filter((v) => v.kind === 'box');
  const parsed = parseVendorReply('\n\n' + mail.body);
  const isChase = /delivery date/i.test(mail.subject);
  // Who sent it? Exact address, then the vendor name in the subject, then the usual vendor of a repeat item in the reply.
  const guess = useMemo(() => {
    const from = mail.from.toLowerCase();
    const exact = c.snap.vendors.filter((v) => v.email && from === v.email.toLowerCase());
    if (exact.length === 1) return exact[0]!.key;
    const bySubject = c.snap.vendors.find((v) => mail.subject.toLowerCase().includes(v.name.toLowerCase()));
    if (bySubject) return bySubject.key;
    const code = c.snap.items.find((i) => i.rep && i.usual && mail.body.includes(i.code));
    return code?.usual ?? '';
  }, [mail, c.snap]);
  const [pick, setPick] = useState(guess);
  const [allow, setAllow] = useState<Set<string>>(new Set());
  const vendor = c.snap.vendors.find((v) => v.key === pick);
  const picker = (
    <div className="vpick"><span className="mut">From</span>
      <Select label="Which vendor sent this reply" value={pick} onChange={setPick} icon={<Truck size={16} aria-hidden="true" />}
        options={[{ value: '', label: 'Choose the vendor' }, ...boxVendors.map((v) => ({ value: v.key, label: v.name }))]} /></div>
  );
  const dismiss = <button className="btn" onClick={() => void c.run(() => c.store.markInboxDone(mail.id))}><XI size={18} aria-hidden="true" />Dismiss</button>;

  if (isChase) {
    const w = c.snap.waiting.find((x) => vendor && x.who === vendor.name);
    return (
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}><b>{vendor?.name ?? mail.from}</b><span className="mut">{mail.subject}</span></div>
        <blockquote className="quote">{mail.body.slice(0, 400)}</blockquote>
        {picker}
        <p className="mut">This looks like an answer to a delivery reminder, not a quotation. Read it, then set the new date.</p>
        <div className="row">
          <button className="btn pri" disabled={!w} title={w ? undefined : 'Pick the vendor you reminded first'} onClick={() => { if (w) { c.dlg({ t: 'reply', w }); void c.store.markInboxDone(mail.id); } }}><MessageSquareReply size={18} aria-hidden="true" />Set the new date</button>
          {dismiss}
        </div>
      </div>
    );
  }

  const items = c.snap.items.filter((i) => i.kind === 'box' && i.stage === 'quote_pending' && !i.vendor);
  const wanted = items.filter((i) => !i.rep);
  const rows = wanted.map((i) => {
    const r = parsed.rates.find((x) => x.code === i.code);
    const others = i.quotes.filter((q) => q.rate && q.vendor !== vendor?.key).map((q) => q.rate!).sort((a, b) => a - b);
    const med = others.length ? others[Math.floor(others.length / 2)]! : null;
    const bad = r ? r.rate > i.poRate * 3 || (med != null && r.rate > 5 * med) : false;
    return { i, rate: r?.rate ?? null, bad };
  }).filter((x) => parsed.rates.some((r) => r.code === x.i.code) || mail.body.includes(x.i.code));
  const good = rows.filter((x) => x.rate != null && (!x.bad || allow.has(x.i.id)));
  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between' }}><b>{vendor?.name ?? mail.from}</b><span className="mut">{mail.subject}</span></div>
      {picker}
      {!vendor && <p className="mut">Choose which vendor this reply is from so the rates are saved against the right one.</p>}
      <p className="mut">Rates read for {good.length} of {rows.length} items. All rates are per piece. Saving stores every rate marked OK or accepted. Rates that look too high or are missing are left out until you accept them.</p>
      <div className="tblwrap"><table className="rtbl">
        <thead><tr><th>Item</th><th className="num">Qty</th><th className="num">PO rate</th><th className="num">Their rate</th><th>Check</th></tr></thead>
        <tbody>{rows.map((x) => (
          <tr key={x.i.id} className={x.bad || x.rate == null ? 'bad' : ''}>
            <td><b>{x.i.code}</b><div className="mut">{x.i.desc}</div></td>
            <td className="num">{x.i.qty.toLocaleString('en-IN')}</td>
            <td className="num">₹{x.i.poRate}</td>
            <td className="num"><b>{x.rate != null ? `₹${x.rate}` : '—'}</b></td>
            <td>{x.rate == null ? 'No rate found' : x.bad ? (allow.has(x.i.id)
              ? <button className="btn sm" onClick={() => setAllow((s) => { const n = new Set(s); n.delete(x.i.id); return n; })}><Check size={16} aria-hidden="true" />Accepted. Undo</button>
              : <><span>Looks too high</span> <button className="btn sm" onClick={() => setAllow((s) => new Set(s).add(x.i.id))}>Accept anyway</button></>) : 'OK'}</td>
          </tr>))}</tbody>
      </table></div>
      <div className="row"><button className="btn pri" disabled={!vendor || !good.length} title={!vendor ? 'Choose the vendor first' : undefined} onClick={() => { if (!vendor) return; const po = good[0]!.i.po; const pr = rateProgress(c.snap, po, mail.id); const left = pr.waiting.filter((k) => k !== vendor.key); const ready = rows.every((x) => x.rate != null && (!x.bad || allow.has(x.i.id))) && left.length === 0 && pr.pending === 0;
          void c.run(() => c.store.saveQuotes(good.map((x) => ({ itemId: x.i.id, vendor: vendor.key, rate: x.rate! })), mail.id), ready ? 'Rates saved. All vendors are in. Now choose the vendors.' : `Rates saved. ${pr.total - left.length} of ${pr.total || 1} vendors' rates in${left.length ? '. Still waiting on ' + left.map((k) => c.m.vname(k)).join(', ') : ''}.`).then(() => { if (ready) c.dlg({ t: 'award', po }); }); }}><SaveI size={18} aria-hidden="true" />Save {good.length} rate{good.length === 1 ? '' : 's'}</button>
        {dismiss}</div>
    </div>
  );
}

export function Inbox({ c }: { c: Ctx }) {
  const [file, setFile] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const pos = c.snap.inbox.filter((m) => m.kind === 'po' || m.kind === 'unknown');
  const replies = c.snap.inbox.filter((m) => m.kind === 'vendor_reply');
  return (
    <>
      <h1>Inbox</h1><p className="sub">Emails from Biodeal and your vendors, read for you.</p>
      {pos.map((m) => <MailReview key={m.id} c={c} mail={m} review={(bytes, po, onDone) => <PoReview c={c} bytes={bytes} parsed={po} messageId={m.messageId} label={`From ${m.from || 'email'}`} onDone={onDone} />} />)}
      {file && <PoReview c={c} bytes={file.bytes} label={file.name} onDone={() => setFile(null)} />}
      <section className="card"><h2>Add a PO PDF yourself</h2><p className="mut">Use this if a PO did not arrive by email.</p>
        <label className="btn upl" htmlFor="pdf"><FileUp size={18} aria-hidden="true" />Choose a PO PDF</label><input id="pdf" className="sr" type="file" accept="application/pdf" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setFile({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }); }} /></section>
      {!pos.length && !file && <section className="card empty">No new POs waiting.</section>}
      {replies.length > 0 && <><h2 style={{ margin: '18px 0 10px' }}>Vendor replies</h2><div className="stack">{replies.map((m) => <VendorReply key={m.id} c={c} mail={m} />)}</div></>}
    </>
  );
}

export function Vendors({ c }: { c: Ctx }) {
  const { snap, m } = c;
  return (
    <>
      <h1>Vendors</h1><p className="sub">Add or remove carton vendors any time. Labels go to one vendor at a fixed rate.</p>
      <ul className="vrows">{snap.vendors.map((v, n) => {
        const its = snap.items.filter((i) => i.vendor === v.key && !i.delivered);
        const pos = new Set(its.map((i) => i.po));
        const lt = its.filter((i) => !i.hold && m.days(i.due) > 0);
        const avg = lt.length ? Math.round(lt.reduce((a, i) => a + m.days(i.due), 0) / lt.length) : 0;
        return (
          <li className="vrow" key={v.key} style={{ '--i': Math.min(n, 6) } as React.CSSProperties}>
            <div className="vr-id"><h2>{v.name}</h2><p className="mut vr-mail">{v.email || 'No email yet'} · {v.kind === 'box' ? 'Cartons' : 'Labels'}</p></div>
            <dl className="vr-stats tn">
              <div><dt>Open POs</dt><dd>{pos.size}</dd></div>
              <div><dt>Pieces to come</dt><dd>{its.reduce((a, i) => a + i.qty, 0).toLocaleString('en-IN')}</dd></div>
              <div><dt>Late</dt><dd className={lt.length ? 'late-t' : ''}>{lt.length ? `${lt.length} · ${avg}d avg` : 'None'}</dd></div>
            </dl>
            <div className="vr-act"><button className="btn sm" disabled={!its.some((i) => i.stage === 'in_production')} title={its.some((i) => i.stage === 'in_production') ? undefined : 'Nothing is in production for this vendor'} onClick={() => c.dlg({ t: 'tracker', vendor: v.key })}><Share2 size={16} aria-hidden="true" />Send tracker<span className="sr"> to {v.name}</span></button><button className="btn sm" disabled={!lt.length} title={lt.length ? undefined : 'Nothing is late for this vendor'} onClick={() => c.dlg({ t: 'remind', who: v.key })}><BellRing size={16} aria-hidden="true" />Draft reminder</button></div>
          </li>);
      })}</ul>
      <div style={{ marginTop: 16 }}><button className="btn" onClick={() => c.dlg({ t: 'vendor' })}><Plus size={18} aria-hidden="true" />Add a vendor</button></div>
    </>
  );
}

void add;
