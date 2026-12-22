import { BridgeStatus } from './bridgeStatus';
import { useMemo, useState, type ReactNode } from 'react';
import { ArrowRight, CheckCircle2, ExternalLink, FileSpreadsheet, LogOut, Mail, Monitor, Moon, Pencil, Plus, Search, Sun, Truck } from 'lucide-react';
import type { Ctx } from './ctx';
import { D, daysBetween, fmt } from './model';
import { Select } from './controls';
import { stepsOf, stuckOf } from './tracker';
import { useTheme } from './theme';
import { getSettings } from './settings';
import { LabelSettings } from './labels';
import { InstallGuide, NotificationSettings } from './notify';
import { createDemoPush, createLivePush } from './pwa';
import { supabase } from './liveStore';
import { EXTRA_COLS, type Kind, type UItem } from './store';

const inr = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN');
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A bar chart where every row opens the list behind it. */
function Bars({ rows, tone = 'var(--brand)', onPick, label }: { rows: { k: string; n: number; sub?: string }[]; tone?: string; onPick: (k: string) => void; label: string }) {
  const mx = Math.max(1, ...rows.map((r) => r.n));
  if (!rows.length) return null;
  return (
    <ul className="cbars" aria-label={label}>
      {rows.map((r) => (
        <li key={r.k}>
          <button className="cbar" onClick={() => onPick(r.k)}>
            <span className="lbl">{r.k}</span>
            <span className="trk"><span className="fill" style={{ '--k': Math.max(0.01, r.n / mx), background: tone } as React.CSSProperties} /></span>
            <span className="n">{r.n}{r.sub ? <small>{r.sub}</small> : null}</span>
            <ArrowRight size={16} aria-hidden="true" className="go" />
          </button>
        </li>
      ))}
    </ul>
  );
}

export function Insights({ c }: { c: Ctx }) {
  const { snap, m } = c;
  const today = D(snap.today);
  const [reason, setReason] = useState<string | null>(null);
  const toTracker = (patch: Partial<Ctx['tf']>) => { c.setTf({ q: '', type: 'all', st: 'open', vendor: 'all', stuck: '', ...patch }); c.go('tracker'); };
  const open = snap.items.filter((i) => !i.delivered);
  const lateDays = (i: UItem) => (i.hold ? 0 : Math.max(0, daysBetween(today, D(i.due))));

  const lateBy = snap.vendors.map((v) => {
    const l = open.filter((i) => i.vendor === v.key && lateDays(i) > 0);
    return { v, n: l.length, avg: l.length ? Math.round(l.reduce((a, i) => a + lateDays(i), 0) / l.length) : 0 };
  }).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);

  const stuck = useMemo(() => {
    const mp = new Map<string, number>();
    open.filter((i) => !i.hold).forEach((i) => mp.set(stuckOf(i), (mp.get(stuckOf(i)) ?? 0) + 1));
    return [...mp].map(([k, n]) => ({ k, n })).sort((a, b) => b.n - a.n);
  }, [open]);

  const reasons = useMemo(() => {
    const mp = new Map<string, typeof snap.slips>();
    snap.slips.forEach((s) => mp.set(s.reason, [...(mp.get(s.reason) ?? []), s]));
    return [...mp].map(([k, v]) => ({ k, n: v.length, list: v })).sort((a, b) => b.n - a.n);
  }, [snap.slips]);

  const score = snap.vendors.map((v) => {
    const done = snap.items.filter((i) => i.vendor === v.key && i.delivered && i.deliveredOn);
    const onTime = done.filter((i) => i.deliveredOn! <= i.due).length;
    const lateDone = done.filter((i) => i.deliveredOn! > i.due);
    const resp = snap.quoteResp?.find((r) => r.vendor === v.key);
    return {
      v, open: open.filter((i) => i.vendor === v.key).length, late: open.filter((i) => i.vendor === v.key && lateDays(i) > 0).length,
      done: done.length, pct: done.length ? Math.round((onTime / done.length) * 100) : null,
      avgLate: lateDone.length ? Math.round(lateDone.reduce((a, i) => a + daysBetween(D(i.due), D(i.deliveredOn!)), 0) / lateDone.length) : 0,
      resp: resp ? resp.hours : null,
    };
  }).filter((r) => r.v.kind === 'box' || r.open || r.done);

  const priced = snap.items.filter((i) => i.vendorRate != null);
  const profitOf = (i: UItem) => (i.poRate - i.vendorRate!) * i.qty;
  const byMonth = useMemo(() => {
    const mp = new Map<string, { p: number; sell: number; n: number }>();
    priced.forEach((i) => { const k = i.pd.slice(0, 7); const e = mp.get(k) ?? { p: 0, sell: 0, n: 0 }; e.p += profitOf(i); e.sell += i.poRate * i.qty; e.n++; mp.set(k, e); });
    return [...mp].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([k, e]) => ({ k, ...e }));
  }, [priced]);
  const byPo = useMemo(() => {
    const mp = new Map<string, { p: number; sell: number; n: number }>();
    priced.forEach((i) => { const e = mp.get(i.po) ?? { p: 0, sell: 0, n: 0 }; e.p += profitOf(i); e.sell += i.poRate * i.qty; e.n++; mp.set(i.po, e); });
    return [...mp].map(([k, e]) => ({ k, ...e })).sort((a, b) => b.p - a.p).slice(0, 8);
  }, [priced]);

  return (
    <>
      <h1>Insights</h1>
      <p className="sub">Tap any bar or row to see the items behind it.</p>
      <div className="pocards">
        <section className="card">
          <h2>Late items by vendor</h2>
          {lateBy.length ? <Bars label="Late items by vendor" tone="var(--bad)" rows={lateBy.map((x) => ({ k: x.v.name, n: x.n, sub: ` · ${x.avg}d avg` }))}
            onPick={(k) => toTracker({ vendor: lateBy.find((x) => x.v.name === k)!.v.key, st: 'late' })} /> : <p className="mut">Nothing is late.</p>}
        </section>
        <section className="card">
          <h2>Where open items are stuck</h2>
          <Bars label="Open items by stuck point" tone="var(--warn)" rows={stuck} onPick={(k) => toTracker({ stuck: k })} />
          {!stuck.length && <p className="mut">No open items.</p>}
        </section>
        <section className="card">
          <h2>Why dates were moved</h2>
          {reasons.length ? <>
            <Bars label="Reasons for moving a date" tone="var(--info)" rows={reasons} onPick={(k) => setReason(reason === k ? null : k)} />
            {reason && <div className="drill"><p className="mut">{reason}</p>
              <ul>{reasons.find((r) => r.k === reason)!.list.map((s, n) => (
                <li key={n}><button className="link" onClick={() => c.go('po', s.po)}>{s.po} · {s.code}</button> <span className="mut">{fmt(s.from)} to {fmt(s.to)}</span></li>))}</ul></div>}
          </> : <p className="mut">No date changes yet. Reasons appear here when you move a delivery date.</p>}
        </section>
      </div>

      <section className="card" style={{ marginTop: 14 }}>
        <h2>Vendor scorecard</h2>
        <div className="tw"><table className="sc">
          <thead><tr><th>Vendor</th><th className="num">Open</th><th className="num">Late now</th><th className="num">On time</th><th className="num">Avg days late</th><th className="num">Quote reply</th></tr></thead>
          <tbody>{score.map((r) => (
            <tr key={r.v.key}>
              <th scope="row"><button className="link" onClick={() => toTracker({ vendor: r.v.key })}>{r.v.name}</button></th>
              <td className="num">{r.open}</td>
              <td className="num">{r.late ? <button className="link bad" onClick={() => toTracker({ vendor: r.v.key, st: 'late' })}>{r.late}</button> : 0}</td>
              <td className="num">{r.pct == null ? <span className="mut">No deliveries yet</span> : `${r.pct}% of ${r.done}`}</td>
              <td className="num">{r.pct == null ? <span className="mut">-</span> : r.avgLate}</td>
              <td className="num">{r.resp == null ? <span className="mut">{r.v.kind === 'label' ? 'Fixed price' : '-'}</span> : r.resp < 1 ? `${Math.max(1, Math.round(r.resp * 60))} min` : r.resp < 48 ? `${r.resp.toFixed(1)} h` : `${(r.resp / 24).toFixed(1)} days`}</td>
            </tr>))}</tbody>
        </table></div>
        <p className="mut sm">On time counts delivered items shipped on or before the due date. Quote reply is the average wait from your request to their first rate.</p>
      </section>

      <section className="card" style={{ marginTop: 14 }}>
        <h2>Profit</h2>
        {priced.length ? <div className="pocards">
          <div><h3>By month of PO date</h3>
            <table className="sc"><thead><tr><th>Month</th><th className="num">Profit</th><th className="num">Margin</th></tr></thead>
              <tbody>{byMonth.map((r) => <tr key={r.k}><th scope="row">{MON[Number(r.k.slice(5)) - 1]} {r.k.slice(0, 4)}</th><td className="num"><b>{inr(r.p)}</b></td><td className="num">{r.sell ? ((r.p / r.sell) * 100).toFixed(1) : 0}%</td></tr>)}</tbody></table></div>
          <div><h3>Best POs</h3>
            <table className="sc"><thead><tr><th>PO</th><th className="num">Profit</th><th className="num">Margin</th></tr></thead>
              <tbody>{byPo.map((r) => <tr key={r.k}><th scope="row"><button className="link" onClick={() => c.go('po', r.k)}>{r.k}</button></th><td className="num"><b>{inr(r.p)}</b></td><td className="num">{r.sell ? ((r.p / r.sell) * 100).toFixed(1) : 0}%</td></tr>)}</tbody></table></div>
        </div> : <p className="mut">Profit appears once vendors are chosen. It is the PO rate minus the vendor rate, times the quantity.</p>}
        {priced.length > 0 && <p className="mut sm">Only items with a vendor rate are counted: {priced.length} of {snap.items.length}.</p>}
      </section>
      <p className="mut sm" style={{ marginTop: 8 }}>{m.pos.length} POs in total.</p>
    </>
  );
}

const rate = (n: number) => '₹' + n.toFixed(2);

/** Text or number cell that turns into a field when pressed. Enter or leaving the field saves, Escape cancels. */
function EditCell({ value, onSave, label, num }: { value: string; onSave: (v: string) => Promise<void>; label: string; num?: boolean }) {
  const [on, setOn] = useState(false);
  const [v, setV] = useState(value);
  if (!on) return <button className="cellbtn" onClick={() => { setV(value); setOn(true); }} aria-label={`Edit ${label}`}>{value || <span className="ph">Add</span>}</button>;
  const done = (save: boolean) => { setOn(false); if (save && v.trim() !== value) void onSave(v.trim()); };
  return <input className="cellin" autoFocus aria-label={label} type={num ? 'number' : 'text'} inputMode={num ? 'numeric' : undefined} value={v}
    onChange={(e) => setV(e.target.value)} onBlur={() => done(true)} onKeyDown={(e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); }} />;
}

export function SheetPage({ c }: { c: Ctx }) {
  const { snap, m } = c;
  const today = D(snap.today);
  const [q, setQ] = useState('');
  const [type, setType] = useState<'all' | Kind>('all');
  const [st, setSt] = useState<'open' | 'late' | 'done'>('open');
  const [vendor, setVendor] = useState('all');
  const sh = snap.sheet;
  const on = /^connected|^synced/i.test(snap.syncText);
  const rows = snap.items.map((i) => ({ i, late: i.delivered || i.hold ? 0 : Math.max(0, daysBetween(today, D(i.due))), since: Math.max(0, daysBetween(today, D(i.pd))) }));
  const needle = q.trim().toLowerCase();
  const shown = rows.filter(({ i, late }) => {
    if (type !== 'all' && i.kind !== type) return false;
    if (vendor !== 'all' && i.vendor !== vendor) return false;
    if (st === 'open' && i.delivered) return false;
    if (st === 'late' && !(late > 0)) return false;
    if (st === 'done' && !i.delivered) return false;
    return !needle || `${i.po} ${i.code} ${i.desc}`.toLowerCase().includes(needle);
  }).sort((a, b) => (b.late - a.late) || (a.i.due < b.i.due ? -1 : 1));
  const chip = <T extends string>(cur: T, set: (v: T) => void, v: T, t: string) => <button key={v} className="chip" aria-pressed={cur === v} onClick={() => set(v)}>{t}</button>;
  return (
    <>
      <h1>Progress sheet</h1>
      <p className="sub">Your own progress sheet, kept in step with the app.</p>
      <section className="card sheetstat">
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div>
            <p><span className={`dot ${on ? '' : 'off'}`} aria-hidden="true" /> <b>{on ? `Google Sheet ${snap.syncText}` : 'Google Sheet not connected yet'}</b></p>
            <p className="mut">{on ? 'Expected delivery and Remarks change both ways about every 10 minutes. Your other columns stay as you keep them in the sheet.' : 'Once the sync script is set up in your Google Sheet, its status shows here.'}</p>
          </div>
          {sh?.url
            ? <a className="btn pri" href={sh.url} target="_blank" rel="noreferrer"><ExternalLink size={18} aria-hidden="true" />Open Google Sheet</a>
            : <div style={{ textAlign: 'right' }}><button className="btn" disabled><ExternalLink size={18} aria-hidden="true" />Open Google Sheet</button><p className="mut sm" style={{ maxWidth: 260 }}>Turns on after the updated sync script is pasted into Google and has run once.</p></div>}
        </div>
        <div className="pocards" style={{ marginTop: 12 }}>
          <div><h3>Recent syncs</h3>{sh?.history.length ? <ul className="plain">{sh.history.map((h, n) => <li key={n}><CheckCircle2 size={16} aria-hidden="true" /> {h.at} <span className="mut">· {h.rows} rows</span></li>)}</ul> : <p className="mut">No sync has run yet.</p>}</div>
          <div><h3>Needs a look</h3>{sh?.conflicts.length ? <ul className="plain">{sh.conflicts.map((h, n) => <li key={n}>{h.at}: {h.text}</li>)}</ul> : <p className="mut">Nothing. The sheet and the app agree.</p>}</div>
        </div>
      </section>

      <label htmlFor="sq" className="sr">Search the sheet</label>
      <div className="sbox"><Search size={18} aria-hidden="true" /><input id="sq" type="search" placeholder="Search PO number, item code or product" value={q} autoComplete="off" onChange={(e) => setQ(e.target.value)} /></div>
      <div className="filters" role="group" aria-label="Type">{chip(type, setType, 'all', 'All')}{chip(type, setType, 'box', 'Cartons')}{chip(type, setType, 'label', 'Labels')}</div>
      <div className="filters" role="group" aria-label="Status">{chip(st, setSt, 'open', 'All open')}{chip(st, setSt, 'late', 'Late')}{chip(st, setSt, 'done', 'Delivered')}
        <Select id="sv" label="Vendor" className="vsel" value={vendor} onChange={setVendor} icon={<Truck size={16} aria-hidden="true" />}
          options={[{ value: 'all', label: 'All vendors' }, ...snap.vendors.map((v) => ({ value: v.key, label: v.name }))]} /></div>
      <p className="mut">{shown.length} item{shown.length === 1 ? '' : 's'}. Columns follow your sheet. Press a cell marked with a pencil heading to change it. Changes reach the Google Sheet at its next sync, within about 10 minutes.</p>
      {!shown.length ? <div className="card empty">No items match.</div> : (
        <div className="sheetwrap" tabIndex={0} role="region" aria-label="Progress sheet">
          <table className="sheet">
            <thead><tr>
              <th>PO Number</th><th>PO Date</th><th>New / Repeat</th><th>PIC</th><th>Description</th><th className="num">PO QTY</th>
              {EXTRA_COLS.slice(0, 4).map((n) => <th key={n} className="ed">{n}</th>)}
              <th className="num">Delay (days)</th><th className="num">PO RATE</th><th className="num">VENDOR RATE</th>
              {EXTRA_COLS.slice(4).map((n) => <th key={n} className="ed">{n}</th>)}
              <th className="ed">Expected delivery</th><th>Delivery date</th><th>Vendor</th><th className="ed">Remarks</th>
            </tr></thead>
            <tbody>{shown.map(({ i, late, since }) => {
              const ex = (n: string) => i.extra?.[n] ?? '';
              const dateCell = (n: string) => <td key={n}><button className="cellbtn" onClick={() => c.dlg({ t: 'cell', id: i.id, col: n })} aria-label={`Edit ${n} for ${i.code}`}>{ex(n) ? fmt(ex(n)) : <span className="ph">Add</span>}</button></td>;
              const textCell = (n: string, num?: boolean) => <td key={n} className={num ? 'num' : ''}><EditCell value={ex(n)} num={num} label={`${n} for ${i.code}`} onSave={(v) => c.run(() => c.store.setExtra(i.id, n, v), `${n} saved.`)} /></td>;
              return (
                <tr key={i.id} className={late > 0 ? 'rlate' : ''}>
                  <td>{i.po}</td><td>{fmt(i.pd)}</td><td>{i.rep ? 'Repeat' : 'New'}</td><td><b>{i.code}</b></td><td className="desc">{i.desc}</td>
                  <td className="num">{i.qty.toLocaleString('en-IN')}</td>
                  {EXTRA_COLS.slice(0, 4).map(dateCell)}
                  <td className="num">{i.delivered ? '' : since}</td>
                  <td className="num">{rate(i.poRate)}</td><td className="num">{i.vendorRate == null ? '' : rate(i.vendorRate)}</td>
                  {textCell('Invoice Qty', true)}{textCell('MRN QTY (pending)', true)}{textCell('Invoice No')}
                  <td><button className="cellbtn" onClick={() => c.dlg({ t: 'date', id: i.id })} aria-label={`Change expected delivery for ${i.code}`}>{fmt(i.due)}{i.est ? ' (est.)' : ''}</button></td>
                  <td>{i.deliveredOn ? fmt(i.deliveredOn) : ''}</td><td>{m.vname(i.vendor) || ''}</td>
                  <td className="desc"><EditCell value={i.rem} label={`Remarks for ${i.code}`} onSave={(v) => c.run(() => c.store.setRemarks(i.id, v), 'Remarks saved.')} /></td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function ThemeSwitch() {
  const { pref, set } = useTheme();
  const opts: ['system' | 'light' | 'dark', string, ReactNode][] = [['system', 'System', <Monitor size={18} aria-hidden="true" />], ['light', 'Light', <Sun size={18} aria-hidden="true" />], ['dark', 'Dark', <Moon size={18} aria-hidden="true" />]];
  return <div className="seg seg-ic" role="group" aria-label="Theme">{opts.map(([k, l, ic]) => <button key={k} type="button" aria-pressed={pref === k} title={l} onClick={() => set(k)}>{ic}<span className="seg-l">{l}</span></button>)}</div>;
}

const EDIT_NAME = { reminders: 'reminders', customer: 'client', email: 'vendor emails', steps: 'production steps' } as const;

export function Settings({ c, onSignOut }: { c: Ctx; onSignOut?: () => void }) {
  const { snap } = c;
  const sheetOn = /^connected|^synced/i.test(snap.syncText);
  const vs = snap.allVendors ?? snap.vendors;
  const st = getSettings();
  const pushApi = useMemo(() => (c.store.mode === 'live' && supabase ? createLivePush(supabase) : createDemoPush()), [c.store.mode]);
  const edit = (section: 'reminders' | 'customer' | 'email' | 'steps') => <button type="button" className="btn sm" onClick={() => c.dlg({ t: 'settings', section })}><Pencil size={16} aria-hidden="true" />Edit<span className="sr"> {EDIT_NAME[section]}</span></button>;
  return (
    <>
      <header className="pagehead"><h1>Settings</h1><p className="sub">Vendors, reminders, emails and how the app looks.</p></header>

      <section className="card"><h2>Appearance</h2><p className="mut">System matches your phone or computer. Saved on this device only.</p><ThemeSwitch /></section>

      <section className="card" style={{ marginTop: 14 }}><h2>Install on this device</h2><InstallGuide /></section>

      <section className="card" style={{ marginTop: 14 }}><h2>Notifications</h2><NotificationSettings api={pushApi} say={c.toast} /></section>

      <section className="card" style={{ marginTop: 14 }}>
        <div className="setrow"><h2>Vendors</h2><button type="button" className="btn" onClick={() => c.dlg({ t: 'vendor' })}><Plus size={18} aria-hidden="true" />Add a vendor</button></div>
        <ul className="vlist">{vs.map((v) => (
          <li key={v.key} className={v.active === false ? 'off' : ''}>
            <div className="grow"><b>{v.name}</b> <span className="tag">{v.kind === 'box' ? 'Cartons' : 'Labels'}</span>{v.active === false && <span className="tag warn">Switched off</span>}
              <div className="mut">{v.email || 'No email yet'}{v.kind === 'label' && v.slabs?.length ? ` · ${v.slabs.length} price slab${v.slabs.length === 1 ? '' : 's'}` : ''}</div></div>
            <button type="button" className="btn sm" onClick={() => c.dlg({ t: 'vendorEdit', key: v.key })}><Pencil size={16} aria-hidden="true" />Edit<span className="sr"> {v.name}</span></button>
          </li>))}</ul>
        <p className="mut sm">A switched-off vendor keeps its history but gets no new quote requests.</p>
      </section>

      <LabelSettings c={c} />

      <div className="pocards" style={{ marginTop: 14 }}>
        <section className="card"><div className="setrow"><h2>Reminders</h2>{edit('reminders')}</div>
          <p>Sent from your own Gmail, only after you press Send.</p>
          <dl className="kv">
            <dt>Offered when</dt><dd>{st.reminders.graceDays === 0 ? 'An item is past its due date' : `An item is more than ${st.reminders.graceDays} day${st.reminders.graceDays === 1 ? '' : 's'} late`}</dd>
            <dt>Subject</dt><dd>{st.reminders.vendorSubject} · N items</dd>
            <dt>Automatic</dt><dd>{st.reminders.auto.mode === 'off' ? 'Off. You send them yourself.' : `${st.reminders.auto.mode === 'approve' ? 'Waits for your approval' : 'Sent without asking'}, ${st.reminders.auto.repeat === 'daily' ? 'every day until fixed' : 'once per late item'}, around ${st.reminders.auto.hour % 12 === 0 ? 12 : st.reminders.auto.hour % 12}:00 ${st.reminders.auto.hour < 12 ? 'am' : 'pm'}`}</dd>
          </dl></section>
        <section className="card"><div className="setrow"><h2>Client: {snap.customerName}</h2>{edit('customer')}</div>
          <p>POs are read from these addresses, and mails to {snap.customerName} go to them.</p>
          <dl className="kv">
            <dt>Addresses</dt><dd>{st.customer.senders.length ? st.customer.senders.map((x) => <div key={x} className="wrapany">{x.startsWith('@') ? `Everyone at ${x}` : x}</div>) : 'No address saved yet'}</dd>
            <dt>Artwork subject</dt><dd>{st.customer.artworkSubject} · N items</dd>
          </dl></section>
        <section className="card"><div className="setrow"><h2>Vendor emails</h2>{edit('email')}</div>
          <dl className="kv">
            <dt>Quote request</dt><dd>{st.email.quoteSubject}</dd>
            <dt>Purchase order</dt><dd>{st.email.poSubject}</dd>
            <dt>Quote emails</dt><dd>{st.email.gmailDrafts ? 'Made as Gmail drafts. You send each one.' : 'Sent from the app.'}</dd>
          </dl></section>
        <section className="card"><div className="setrow"><h2>Production steps</h2>{edit('steps')}</div>
          <p className="mut">Cartons</p><div className="tags">{stepsOf('box').map((s) => <span className="tag" key={s}>{s}</span>)}</div>
          <p className="mut" style={{ marginTop: 10 }}>Labels</p><div className="tags">{stepsOf('label').map((s) => <span className="tag" key={s}>{s}</span>)}</div></section>
        <section className="card"><h2>Connections</h2>
          <dl className="kv">
            <dt><Mail size={16} aria-hidden="true" style={{ verticalAlign: '-3px' }} /> Gmail</dt><dd>Linked through your Apps Script bridge. It reads replies and sends the emails you approve, every few minutes.</dd>
            <dt><FileSpreadsheet size={16} aria-hidden="true" style={{ verticalAlign: '-3px' }} /> Google Sheet</dt><dd>{sheetOn ? snap.syncText : 'Not connected yet'}. <button type="button" className="link" onClick={() => c.go('sheet')}>Open Progress sheet</button></dd>
          </dl>
          <BridgeStatus bridge={snap.bridge} /></section>
      </div>

      <section className="card" style={{ marginTop: 14 }}><h2>Reminder activity</h2>
        {snap.reminderLog?.length ? <ul className="plain">{snap.reminderLog.map((l, n) => <li key={n}><Mail size={16} aria-hidden="true" /> <span>{l.text} <span className="mut">· {l.at}</span></span></li>)}</ul> : <p className="mut">No reminders yet. Sent and prepared ones show here.</p>}</section>

      <section className="card" style={{ marginTop: 14 }}><h2>Account</h2>
        <p>Signed in as <b>{snap.account || 'demo user'}</b></p>
        {onSignOut && <button type="button" className="btn" onClick={onSignOut}><LogOut size={18} aria-hidden="true" />Sign out</button>}</section>
      <p className="mut sm foot">PressLoop · POs, vendor quotes and delivery tracking for Arjun Print and Pack.</p>
    </>
  );
}
