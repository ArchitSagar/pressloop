import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Select } from './controls';
import { CalendarClock, Search, ArrowLeft, ArrowRight, BellRing, MessageSquareReply, Save as SaveI, X as XI, Check, Clock3, FilePlus2, FileSearch, FileUp, Mail, PenLine, Plus, Send as SendI, Truck, Award as AwardI } from 'lucide-react';
import { isRepeat, parsePoPdf, parseVendorReply, classifyItem, validateConfig, type ParsedPo } from '@pressloop/core';
import cfgRaw from '../../../config/tenants/demo.json';
import type { Ctx } from './ctx';
import { add, fmt, KN, type Job } from './model';
import { ItemPill, PoCard, PoPill, Pill, Stepper, whoTxt } from './ui';
import { REASONS, type ImportRow, type InboxMail, type UItem } from './store';

const cfg = validateConfig(cfgRaw);
const BTN_ICON: Record<string, ReactNode> = {
  'Review PO': <FileSearch size={18} />, 'Draft Gmail reminder': <BellRing size={18} />, 'Open PO': <ArrowRight size={18} />,
  'Send quote requests': <SendI size={18} />, 'Check vendor replies': <Mail size={18} />, 'Review rates and choose vendors': <AwardI size={18} />, 'Choose vendors': <AwardI size={18} />,
  'Mark artwork received': <Check size={18} />, 'Record delivery': <Truck size={18} />, 'Add a vendor': <Plus size={18} />, 'Demo: simulate vendor replies': <Mail size={18} />,
};
const iconFor = (t: string): ReactNode => BTN_ICON[t] ?? (t.startsWith('Send PO') ? <SendI size={18} /> : null);
const TODO_ICON: Record<string, ReactNode> = { '✉': <Mail size={18} />, '✎': <PenLine size={18} />, '⏰': <BellRing size={18} /> };
const bar = (rows: [string, number][], col?: string) => {
  const mx = Math.max(1, ...rows.map((r) => r[1]));
  return rows.map((r) => (
    <div className="bar" key={r[0]}><span className="lbl">{r[0]}</span><span className="trk"><span className="fill" style={{ display: 'block', width: `${(r[1] / mx) * 100}%`, background: col }} /></span><span className="n">{r[1]}</span></div>
  ));
};

export function Today({ c }: { c: Ctx }) {
  const { snap, m } = c;
  const P = m.pos;
  const op = P.filter((p) => p.st !== 'done');
  const late = op.filter((p) => p.st === 'late'), soon = op.filter((p) => p.st === 'soon');
  const bio = op.filter((p) => p.bio), you = op.filter((p) => p.you);
  const worst = [...late].sort((a, b) => b.late - a.late)[0];
  const poMails = snap.inbox.filter((x) => x.kind === 'po');
  const todo: { ic: string; e: string; t: string; s: string; b: string; pri: number; run: () => void; primary?: boolean }[] = [];
  poMails.forEach((x) => todo.push({ ic: 'biodeal', e: '✉', t: `New Biodeal PO arrived: ${x.subject}`, s: 'Read from the email PDF. Check it and create the PO.', b: 'Review PO', pri: 3, primary: true, run: () => c.go('inbox') }));
  P.forEach((p) => p.jobs.forEach((j) => {
    if (j.who === 'you') todo.push({ ic: 'you', e: '✎', t: `${p.id} · ${KN[j.kind]}: ${j.msg}`, s: `${j.open.length} items` + (j.late ? ` · ${j.late} days late` : ''), b: j.act === 'award' ? 'Choose vendors' : 'Open PO', pri: j.act === 'award' ? 2 : j.late ? 1 : 0, primary: j.act === 'award', run: () => j.act === 'award' ? c.dlg({ t: 'award', po: p.id }) : c.go('po', p.id) });
  }));
  const byV: Record<string, { pos: Set<string>; w: number; ids: string[] }> = {};
  P.forEach((p) => p.jobs.forEach((j) => {
    if (j.who === 'vendor' && j.late > 0) j.open.forEach((i) => {
      if (i.delivered || i.hold || m.days(i.due) <= 0 || !i.vendor) return;
      const o = (byV[i.vendor] ??= { pos: new Set(), w: 0, ids: [] });
      o.pos.add(p.id); o.ids.push(i.id); o.w = Math.max(o.w, m.days(i.due));
    });
  }));
  Object.entries(byV).forEach(([v, o]) => {
    if (snap.waiting.some((w) => w.who === m.vname(v))) return;
    todo.push({ ic: 'bad', e: '⏰', t: `Chase ${m.vname(v)}: ${o.pos.size} PO${o.pos.size > 1 ? 's are' : ' is'} late, worst ${o.w} days`, s: 'Gmail reminder is ready to review', b: 'Draft Gmail reminder', pri: 2, primary: true, run: () => c.dlg({ t: 'remind', who: v }) });
  });
  const bl = P.filter((p) => p.op.some((j) => j.who === 'biodeal' && (j.late > 0 || p.st === 'late')));
  if (bl.length) todo.push({ ic: 'biodeal', e: '✉', t: `Remind Biodeal: artwork pending on ${bl.length} PO${bl.length > 1 ? 's' : ''}`, s: 'Late POs held up by Biodeal', b: 'Draft Gmail reminder', pri: 1, primary: true, run: () => c.dlg({ t: 'remind', who: 'biodeal' }) });
  todo.sort((a, b) => b.pri - a.pri);
  const next7 = op.filter((p) => p.due && p.dd >= 0 && p.dd <= 7).sort((a, b) => a.dd - b.dd).slice(0, 6);
  const goto = (st: string) => { c.setFlt({ q: '', type: 'all', st }); c.go('pos'); };
  const heading = new Date(snap.today + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const chases = (() => { const g = new Map<string, { w: (typeof snap.waiting)[number]; n: number }>(); snap.waiting.forEach((w) => { const k = w.who + '|' + [...w.ids].sort().join(','); const e = g.get(k); if (e) e.n++; else g.set(k, { w, n: 1 }); }); return [...g.values()]; })();
  return (
    <>
      <h1>{heading}</h1>
      <p className="sub">{late.length ? `${late.length} PO${late.length === 1 ? ' is' : 's are'} late${worst ? `, ${worst.id} is the oldest at ${worst.late} days` : ''}.` : 'Nothing is late today.'} {you.length === 0 ? 'Nothing needs a step from you.' : you.length === 1 ? '1 PO needs a step from you.' : `${you.length} POs need a step from you.`}</p>
      <div className="kpis">
        <button className="kpi" onClick={() => goto('open')}><b>{op.length}</b><span>Total open POs</span></button>
        <button className="kpi bad" onClick={() => goto('late')}><b>{late.length}</b><span>POs late</span></button>
        <button className="kpi warn" onClick={() => goto('soon')}><b>{soon.length}</b><span>Due in next 3 days</span></button>
        <button className="kpi info" onClick={() => goto('bio')}><b>{bio.length}</b><span>Waiting on Biodeal</span></button>
        <button className="kpi" onClick={() => goto('you')}><b>{you.length}</b><span>Waiting on you</span></button>
      </div>
      <section><h2>Do now</h2><div className="stack">
        {todo.length ? todo.slice(0, 9).map((t, k) => (
          <div className="todo" key={k}><span className={`ic ${t.ic}`} aria-hidden="true">{TODO_ICON[t.e] ?? <Check size={18} />}</span><div className="grow"><p><b>{t.t}</b></p><small>{t.s}</small></div><button className={`btn ${t.primary ? 'pri' : ''}`} onClick={t.run}>{iconFor(t.b)}{t.b}</button></div>
        )) : <div className="card empty">Nothing needs you right now.</div>}
      </div></section>
      <section><h2>Waiting for replies</h2>
        {chases.length ? <div className="stack">{chases.map(({ w, n }) => (
          <div className="todo" key={w.id}><span className="ic vendor" aria-hidden="true"><Clock3 size={18} /></span><div className="grow"><p><b>{w.who}</b> was chased {n > 1 ? `${n} times, last ${w.at}` : w.at}</p><small>{w.ids.length} item{w.ids.length === 1 ? '' : 's'} · no reply yet</small></div>{w.ids.length > 0 && <button className="btn" onClick={() => c.dlg({ t: 'reply', w })}><MessageSquareReply size={18} aria-hidden="true" />Log reply</button>}</div>
        ))}</div> : <div className="card empty">No open chases. Reminders you send appear here until a vendor replies.</div>}
      </section>
      <section><h2>Due in the next 7 days</h2>
        {next7.length ? <div className="pocards">{next7.map((p) => <PoCard key={p.id} p={p} m={m} onOpen={(id) => c.go('po', id)} />)}</div> : <div className="card empty">No POs due this week.</div>}
      </section>
    </>
  );
}

export function POs({ c }: { c: Ctx }) {
  const f = c.flt;
  const P = c.m.pos.filter((p) => {
    if (f.q && !(p.id + ' ' + p.items.map((i) => i.code + ' ' + i.desc).join(' ')).toLowerCase().includes(f.q.toLowerCase())) return false;
    if (f.type !== 'all' && !p.jobs.some((j) => j.kind === f.type)) return false;
    if (f.st === 'open') return p.st !== 'done';
    if (f.st === 'late') return p.st === 'late';
    if (f.st === 'soon') return p.st === 'soon';
    if (f.st === 'bio') return p.st !== 'done' && p.bio;
    if (f.st === 'you') return p.st !== 'done' && p.you;
    if (f.st === 'done') return p.st === 'done';
    return true;
  }).sort((a, b) => (b.late - a.late) || ((a.due ?? 'z') < (b.due ?? 'z') ? -1 : 1));
  const chip = (g: 'type' | 'st', v: string, t: string) => (
    <button key={v} className="chip" aria-pressed={f[g] === v} onClick={() => c.setFlt({ ...f, [g]: v })}>{t}</button>
  );
  return (
    <>
      <h1>POs</h1><p className="sub">Most urgent first.</p>
      <label htmlFor="q" className="sr">Search POs</label>
      <div className="sbox"><Search size={18} aria-hidden="true" /><input id="q" type="search" placeholder="Search PO number, item code or product" value={f.q} autoComplete="off" onChange={(e) => c.setFlt({ ...f, q: e.target.value })} /></div>
      <div className="filters" role="group" aria-label="Type">{chip('type', 'all', 'All')}{chip('type', 'box', 'Cartons')}{chip('type', 'label', 'Labels')}</div>
      <div className="filters" role="group" aria-label="Status">{chip('st', 'open', 'All open')}{chip('st', 'late', 'Late')}{chip('st', 'soon', 'Due in 3 days')}{chip('st', 'bio', 'Waiting on Biodeal')}{chip('st', 'you', 'Waiting on you')}{chip('st', 'done', 'Delivered')}</div>
      <p className="mut">{P.length} PO{P.length === 1 ? '' : 's'}</p>
      {P.length ? <div className="pocards">{P.map((p) => <PoCard key={p.id} p={p} m={c.m} onOpen={(id) => c.go('po', id)} />)}</div> : <div className="card empty">No POs match. Clear the search or pick another filter.</div>}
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
  if (j.act === 'award') out.push(B('Review rates and choose vendors', () => c.dlg({ t: 'award', po: j.po }), true));
  if (j.act === 'art') out.push(B('Mark artwork received', () => void c.run(() => c.store.markArtwork(j.open.filter((i) => i.artworkMissing).map((i) => i.id)), 'Artwork marked received.'), true));
  if (j.act === 'sendpo') out.push(B(j.kind === 'box' ? 'Send PO to vendors' : 'Send PO to ' + (c.m.vname(j.open[0]?.vendor ?? null) || 'vendor'), () => c.dlg({ t: 'send', po: j.po, kind: j.kind }), true));
  if (j.who === 'biodeal') out.push(B('Draft Gmail reminder', () => c.dlg({ t: 'remind', who: 'biodeal' })));
  if (j.who === 'vendor' && j.phase === 'running' && j.late > 0 && j.open[0]?.vendor) out.push(B('Draft Gmail reminder', () => c.dlg({ t: 'remind', who: j.open[0]!.vendor!, po: j.po }), true));
  const early = j.act === 'art' || j.act === 'sendpo';
  if (j.phase === 'running' && j.who !== 'done' && !early) out.push(B('Record delivery', () => c.dlg({ t: 'deliver', po: j.po, kind: j.kind })));
  return <>{out}</>;
}

export function PoPage({ c }: { c: Ctx }) {
  const { m, snap } = c;
  const its = snap.items.filter((i) => i.po === c.poId);
  if (!its.length) return <><button className="btn link back" onClick={() => c.go('pos')}><ArrowLeft size={16} aria-hidden="true" />All POs</button><div className="card empty">PO not found.</div></>;
  const p = m.poInfo(c.poId!, its);
  const hist = snap.slips.filter((s) => s.po === c.poId);
  return (
    <>
      <button className="btn link back" onClick={() => c.go('pos')}><ArrowLeft size={16} aria-hidden="true" />All POs</button>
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
                <td><b>{i.code}</b> <span className={`pill ${i.rep ? 'p-rep' : 'p-new'}`}>{i.rep ? 'Repeat' : 'New'}</span><small>{i.desc}</small>{i.rem && <small>Note: {i.rem}</small>}</td>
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
function PoReview({ c, bytes, label, onDone }: { c: Ctx; bytes: Uint8Array; label: string; onDone: () => void }) {
  const [po, setPo] = useState<ParsedPo | null>(null);
  const [err, setErr] = useState('');
  const url = useMemo(() => URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/pdf' })), [bytes]);
  useEffect(() => { parsePoPdf(cfg.customer.parser, bytes).then(setPo).catch((e) => setErr(String(e.message ?? e))); return () => URL.revokeObjectURL(url); }, [bytes, url]);
  if (err) return <section className="card"><div className="note"><b>Could not read this PDF.</b> {err}</div></section>;
  if (!po) return <section className="card"><p className="mut">Reading {label}…</p></section>;
  const usual = c.snap.usualByCode;
  const rows: ImportRow[] = po.items.map((i) => {
    const kind = classifyItem(i.code, cfg) === 'label' ? 'label' : 'box';
    const rep = isRepeat(i.code, usual);
    return { code: i.code, desc: i.description, qty: i.qty, poRate: i.poRate, expected: i.deliveryDate, kind, sr: i.srNo, rep, artworkMissing: !rep && kind === 'box' };
  });
  const box = rows.filter((r) => r.kind === 'box'), lab = rows.filter((r) => r.kind === 'label');
  const exists = c.snap.items.some((i) => i.po === po.poNumber);
  const goes = (r: ImportRow) => r.kind === 'label' ? `${c.m.vname(c.snap.vendors.find((v) => v.kind === 'label')?.key ?? null)} (fixed rate)` : r.rep ? `${c.m.vname(usual[r.code] ?? null) || 'usual vendor'} (usual vendor)` : 'All vendors for a quote';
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
      <div className="row" style={{ marginTop: 14 }}><button className="btn pri" disabled={exists || !rows.length} onClick={() => void c.run(async () => { await c.store.importPo(po, rows); onDone(); c.go('po', po.poNumber); }, `PO ${po.poNumber} created: ${box.length} cartons and ${lab.length} labels.`)}><FilePlus2 size={18} aria-hidden="true" />Create PO and split into cartons and labels</button></div>
    </section>
  );
}

function MailReview({ c, mail }: { c: Ctx; mail: InboxMail }) {
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { if (mail.path && c.store.fetchPdf) c.store.fetchPdf(mail.path).then(setBytes).catch((e) => setErr(String(e.message ?? e))); }, [mail.path]); // eslint-disable-line react-hooks/exhaustive-deps
  if (err) return <section className="card"><div className="note">Could not open the PDF for {mail.subject}: {err}</div></section>;
  if (!bytes) return <section className="card"><p className="mut">Opening PDF for {mail.subject}…</p></section>;
  return <PoReview c={c} bytes={bytes} label={`From ${mail.from || 'email'}`} onDone={() => void c.store.markInboxDone(mail.id)} />;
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
      <div className="row"><button className="btn pri" disabled={!vendor || !good.length} title={!vendor ? 'Choose the vendor first' : undefined} onClick={() => vendor && void c.run(() => c.store.saveQuotes(good.map((x) => ({ itemId: x.i.id, vendor: vendor.key, rate: x.rate! })), mail.id), 'Rates saved. Now choose the vendors.').then(() => c.dlg({ t: 'award', po: good[0]!.i.po }))}><SaveI size={18} aria-hidden="true" />Save {good.length} rate{good.length === 1 ? '' : 's'}</button>
        {dismiss}</div>
    </div>
  );
}

export function Inbox({ c }: { c: Ctx }) {
  const [file, setFile] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const pos = c.snap.inbox.filter((m) => m.kind === 'po');
  const replies = c.snap.inbox.filter((m) => m.kind === 'vendor_reply');
  return (
    <>
      <h1>Inbox</h1><p className="sub">Emails from Biodeal and your vendors, read for you.</p>
      {pos.map((m) => <MailReview key={m.id} c={c} mail={m} />)}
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
      <div className="pocards">{snap.vendors.map((v) => {
        const its = snap.items.filter((i) => i.vendor === v.key && !i.delivered);
        const pos = new Set(its.map((i) => i.po));
        const lt = its.filter((i) => !i.hold && m.days(i.due) > 0);
        const avg = lt.length ? Math.round(lt.reduce((a, i) => a + m.days(i.due), 0) / lt.length) : 0;
        return (
          <div className="card" key={v.key}>
            <div className="row" style={{ justifyContent: 'space-between' }}><h2>{v.name}</h2>{lt.length ? <Pill cls="p-late">{lt.length} late</Pill> : <Pill cls="p-ok">All on time</Pill>}</div>
            <p className="mut" style={{ margin: '4px 0 10px' }}>{v.email}</p>
            <p>{pos.size} open PO{pos.size === 1 ? '' : 's'} · {its.reduce((a, i) => a + i.qty, 0).toLocaleString('en-IN')} pcs still to come<br />{lt.length ? `${lt.length} late item${lt.length === 1 ? '' : 's'}, ${avg} day${avg === 1 ? '' : 's'} late on average` : 'Nothing is late'}</p>
            <div className="row" style={{ marginTop: 10 }}><button className="btn" disabled={!lt.length} title={lt.length ? undefined : 'Nothing is late for this vendor'} onClick={() => c.dlg({ t: 'remind', who: v.key })}><BellRing size={18} aria-hidden="true" />Draft Gmail reminder</button></div>
          </div>);
      })}</div>
      <div style={{ marginTop: 16 }}><button className="btn" onClick={() => c.dlg({ t: 'vendor' })}><Plus size={18} aria-hidden="true" />Add a vendor</button></div>
    </>
  );
}

export function Insights({ c }: { c: Ctx }) {
  const { snap, m } = c;
  const P = m.pos.filter((p) => p.st !== 'done');
  const jobs = P.flatMap((p) => p.jobs.filter((j) => j.who !== 'done'));
  const by: [string, number][] = (['you', 'biodeal', 'vendor', 'hold'] as const).map((w) => [{ you: 'You', biodeal: 'Biodeal', vendor: 'Vendors', hold: 'On hold' }[w], jobs.filter((j) => j.who === w).length]);
  const lt = P.filter((p) => p.st === 'late');
  const bk: [string, number][] = ([['1 to 3 days', 1, 3], ['4 to 7 days', 4, 7], ['8 to 14 days', 8, 14], ['15 days or more', 15, 999]] as const).map((b) => [b[0], lt.filter((p) => p.late >= b[1] && p.late <= b[2]).length]);
  const vs: [string, number][] = snap.vendors.map((v) => {
    const l = snap.items.filter((i) => i.vendor === v.key && !i.delivered && !i.hold && m.days(i.due) > 0);
    return [v.name, l.length ? Math.round(l.reduce((a, i) => a + m.days(i.due), 0) / l.length) : 0];
  });
  const rs: [string, number][] = REASONS.map((r) => [r, snap.slips.filter((s) => s.reason === r).length] as [string, number]).filter((r) => r[1]);
  return (
    <>
      <h1>Insights</h1><p className="sub">Where the delays come from.</p>
      <div className="pocards">
        <section className="card"><h2>Open jobs: who is holding them</h2>{bar(by)}</section>
        <section className="card"><h2>Late POs by age</h2>{bar(bk, 'var(--bad)')}</section>
        <section className="card"><h2>Average days late by vendor</h2>{bar(vs, 'var(--warn)')}</section>
        <section className="card"><h2>Why dates were moved</h2>{rs.length ? bar(rs, 'var(--info)') : <p className="mut">No date changes yet.</p>}<p className="mut" style={{ fontSize: 13 }}>Based on {snap.slips.length} changes.</p></section>
      </div>
      <p className="note" style={{ marginTop: 14 }}>On-time delivery % needs finished POs. This fills in as you record deliveries here.</p>
    </>
  );
}

export function Settings({ c }: { c: Ctx }) {
  const sheetOn = /^connected|^synced/i.test(c.snap.syncText);
  return (
    <>
      <h1>Settings</h1><p className="sub">Connections and sync.</p>
      <div className="pocards">
        {sheetOn && <section className="card"><h2>Google Sheet</h2><p className="mut">Last {c.snap.syncText}. The sheet updates every 10 minutes.</p></section>}
        <section className="card"><h2>Gmail</h2><p className="mut">Emails you approve here are sent from your own Gmail by the bridge script. Reminders and quote requests are not sent until you press Send.</p></section>
      </div>
      {sheetOn && <section style={{ marginTop: 20 }}><h2>Needs a look</h2><p className="mut">Changes made in the sheet that differ from the app.</p><div className="card empty">Nothing to review.</div></section>}
      <section style={{ marginTop: 20 }} className="card"><h2>Reasons for moving a date</h2><p className="mut">{REASONS.join(' · ')}</p></section>
    </>
  );
}
void add;
