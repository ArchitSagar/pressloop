import { useMemo, useState } from 'react';
import { validateConfig } from '@pressloop/core';
import cfgRaw from '../../../config/tenants/demo.json';
import type { Ctx } from './ctx';
import { D, daysBetween, fmt } from './model';
import { Pill } from './ui';
import type { Kind, UItem } from './store';

const cfg = validateConfig(cfgRaw);
const stepsOf = (k: Kind) => cfg.itemTypes[k === 'box' ? 'carton' : 'label'].steps;
const rate = (n: number) => '₹' + n.toFixed(2);
const ALL_STEPS = stepsOf('box');

type Mode = 'prod' | 'sheet';

interface Row { i: UItem; late: number; stuck: string; since: string; days: number; firstOpen: string | null }

export function Tracker({ c }: { c: Ctx }) {
  const { snap, m } = c;
  const [mode, setMode] = useState<Mode>('prod');
  const [q, setQ] = useState('');
  const [type, setType] = useState<'all' | Kind>('all');
  const [st, setSt] = useState<'open' | 'late' | 'done'>('open');
  const [vendor, setVendor] = useState('all');
  const today = D(snap.today);

  const rows: Row[] = useMemo(() => snap.items.map((i) => {
    const steps = i.steps ?? {};
    const list = stepsOf(i.kind);
    const firstOpen = list.find((s) => !steps[s]) ?? null;
    const dates = Object.values(steps).sort();
    const since = dates.length ? dates[dates.length - 1]! : i.pd;
    const late = i.delivered || i.hold ? 0 : Math.max(0, daysBetween(today, D(i.due)));
    let stuck: string;
    if (i.delivered) stuck = 'Delivered';
    else if (i.hold) stuck = 'On hold';
    else if (i.stage === 'new') stuck = 'Needs a quote request';
    else if (i.stage === 'quote_pending') stuck = 'Waiting for vendor rates';
    else if (i.artworkMissing) stuck = 'Waiting for Biodeal artwork';
    else if (i.stage === 'awarded') stuck = 'PO not sent to vendor yet';
    else stuck = firstOpen ? `At ${firstOpen}` : 'All steps done';
    return { i, late, stuck, since, days: Math.max(0, daysBetween(today, D(since))), firstOpen };
  }), [snap.items, today]);

  const needle = q.trim().toLowerCase();
  const shown = rows.filter((r) => {
    const { i } = r;
    if (type !== 'all' && i.kind !== type) return false;
    if (vendor !== 'all' && i.vendor !== vendor) return false;
    if (st === 'open' && i.delivered) return false;
    if (st === 'late' && !(r.late > 0)) return false;
    if (st === 'done' && !i.delivered) return false;
    if (needle && !`${i.po} ${i.code} ${i.desc}`.toLowerCase().includes(needle)) return false;
    return true;
  }).sort((a, b) => (b.late - a.late) || (a.i.due < b.i.due ? -1 : a.i.due > b.i.due ? 1 : 0) || a.i.code.localeCompare(b.i.code));

  const chip = <T extends string>(cur: T, set: (v: T) => void, v: T, t: string) => (
    <button key={v} className="chip" aria-pressed={cur === v} onClick={() => set(v)}>{t}</button>
  );
  // Show the tick at once; the saved state replaces it when the reload finishes.
  const [pend, setPend] = useState<Record<string, boolean>>({});
  const toggle = (i: UItem, step: string, done: boolean) => {
    const k = `${i.id}|${step}`;
    setPend((p) => ({ ...p, [k]: done }));
    void c.run(() => c.store.setStep(i.id, step, done)).finally(() => setPend((p) => { const n = { ...p }; delete n[k]; return n; }));
  };

  return (
    <>
      <h1>Tracker</h1>
      <p className="sub">Where every item is stuck. Late items first.</p>
      <label htmlFor="tq" className="sr">Search tracker</label>
      <input id="tq" type="search" placeholder="Search PO number, item code or product" value={q} autoComplete="off" onChange={(e) => setQ(e.target.value)} />
      <div className="filters" role="group" aria-label="View">{chip(mode, setMode, 'prod', 'Production steps')}{chip(mode, setMode, 'sheet', 'Sheet columns')}</div>
      <div className="filters" role="group" aria-label="Type">{chip(type, setType, 'all', 'All')}{chip(type, setType, 'box', 'Cartons')}{chip(type, setType, 'label', 'Labels')}</div>
      <div className="filters" role="group" aria-label="Status">{chip(st, setSt, 'open', 'All open')}{chip(st, setSt, 'late', 'Late')}{chip(st, setSt, 'done', 'Delivered')}
        <label className="sr" htmlFor="tv">Vendor</label>
        <select id="tv" className="vsel" value={vendor} onChange={(e) => setVendor(e.target.value)}>
          <option value="all">All vendors</option>
          {snap.vendors.map((v) => <option key={v.key} value={v.key}>{v.name}</option>)}
        </select>
      </div>
      <p className="mut">{shown.length} item{shown.length === 1 ? '' : 's'}{shown.some((r) => r.late > 0) ? ` · ${shown.filter((r) => r.late > 0).length} late` : ''}</p>
      {!shown.length && <div className="card empty">No items match. Clear the search or pick another filter.</div>}
      {mode === 'prod' && <div className="tk">{shown.map((r) => <TrackCard key={r.i.id} r={r} c={c} pend={pend} onToggle={toggle} />)}</div>}
      {mode === 'sheet' && shown.length > 0 && (
        <div className="sheetwrap" tabIndex={0} role="region" aria-label="Sheet of all items">
          <table className="sheet">
            <thead><tr>
              <th>PO</th><th>PO date</th><th>New / Repeat</th><th>Item</th><th>Description</th><th className="num">Qty</th><th>Artwork</th><th>Vendor</th>
              <th className="num">PO rate</th><th className="num">Vendor rate</th>
              {ALL_STEPS.map((s) => <th key={s}>{s}</th>)}
              <th>Due</th><th className="num">Late (days)</th><th>Remarks</th>
            </tr></thead>
            <tbody>{shown.map((r) => {
              const { i } = r; const steps = i.steps ?? {}; const mine = stepsOf(i.kind);
              return (
                <tr key={i.id} className={r.late > 0 ? 'rlate' : ''}>
                  <td>{i.po}</td><td>{fmt(i.pd)}</td><td>{i.rep ? 'Repeat' : 'New'}</td><td><b>{i.code}</b></td><td className="desc">{i.desc}</td>
                  <td className="num">{i.qty.toLocaleString('en-IN')}</td><td>{i.kind === 'label' ? '-' : i.artworkMissing ? 'Missing' : 'OK'}</td><td>{m.vname(i.vendor) || '-'}</td>
                  <td className="num">{rate(i.poRate)}</td><td className="num">{i.vendorRate == null ? '-' : rate(i.vendorRate)}</td>
                  {ALL_STEPS.map((s) => <td key={s}>{mine.includes(s) ? (steps[s] ? fmt(steps[s]) : '') : <span className="mut">n/a</span>}</td>)}
                  <td>{fmt(i.due)}{i.est ? ' (est.)' : ''}</td><td className="num">{r.late > 0 ? r.late : ''}</td><td>{i.rem}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
    </>
  );
}

function TrackCard({ r, c, pend, onToggle }: { r: Row; c: Ctx; pend: Record<string, boolean>; onToggle: (i: UItem, s: string, d: boolean) => void }) {
  const { i } = r;
  const steps = i.steps ?? {};
  const canTick = i.stage === 'in_production' && !i.delivered;
  const list = stepsOf(i.kind);
  return (
    <article className={`card tkc ${r.late > 0 ? 'late' : ''}`} aria-label={`${i.code} on ${i.po}`}>
      <div className="tkh">
        <div className="grow">
          <p><b>{i.code}</b> <span className="mut">{i.po} · {i.kind === 'box' ? 'Carton' : 'Label'} · {i.qty.toLocaleString('en-IN')} pcs</span></p>
          <small>{i.desc}</small>
        </div>
        <div className="tkd">
          {r.late > 0 ? <Pill cls="p-late">{r.late} day{r.late === 1 ? '' : 's'} late</Pill> : i.delivered ? <Pill cls="p-done">Delivered</Pill> : <Pill cls="p-ok">On track</Pill>}
          <small>Due {fmt(i.due)}{i.est ? ' (est.)' : ''}</small>
        </div>
      </div>
      <p className="stuck"><b>{r.stuck}</b>{!i.delivered && r.days > 0 ? <span className="mut"> · {r.days} day{r.days === 1 ? '' : 's'} since {Object.keys(steps).length ? 'last step' : 'PO date'}</span> : null}{i.vendor ? <span className="mut"> · {c.m.vname(i.vendor)}</span> : null}</p>
      <ol className="tksteps" aria-label={`Production steps for ${i.code}`}>
        {list.map((s) => {
          const k = `${i.id}|${s}`;
          const on = k in pend ? pend[k]! : !!steps[s];
          return (
          <li key={s}>
            <label className={`tkstep ${on ? 'on' : ''} ${canTick ? '' : 'off'}`}>
              <input type="checkbox" checked={on} disabled={!canTick} onChange={(e) => onToggle(i, s, e.target.checked)} />
              <span className="tkname">{s}</span>
              <span className="tkdate">{steps[s] ? fmt(steps[s]) : on ? 'Saving…' : ''}</span>
            </label>
          </li>
          );
        })}
      </ol>
      {!canTick && !i.delivered && <small className="mut">Steps open once the PO has been sent to the vendor.</small>}
    </article>
  );
}
