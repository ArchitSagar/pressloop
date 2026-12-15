import { useMemo, useState, type ReactNode } from 'react';
import { ArrowRight, Check, Lock, Search, Share2, Truck, X } from 'lucide-react';
import { Select } from './controls';
import { getSettings } from './settings';
import type { Ctx } from './ctx';
import { D, daysBetween, fmt } from './model';
import { Pill } from './ui';
import type { Kind, UItem } from './store';

const stepsOf = (k: Kind) => getSettings().steps[k === 'box' ? 'carton' : 'label'];

interface Row { i: UItem; late: number; stuck: string; since: string; days: number; firstOpen: string | null }

export function stuckOf(i: UItem): string {
  const firstOpen = stepsOf(i.kind).find((s) => !(i.steps ?? {})[s]) ?? null;
  if (i.delivered) return 'Delivered';
  if (i.hold) return 'On hold';
  if (i.stage === 'new') return 'Needs a quote request';
  if (i.stage === 'quote_pending') return 'Waiting for vendor rates';
  if (i.artworkMissing) return 'Waiting for Biodeal artwork';
  if (i.stage === 'awarded') return 'PO not sent to vendor yet';
  return firstOpen ? `At ${firstOpen}` : 'All steps done';
}
export { stepsOf };
export function Tracker({ c }: { c: Ctx }) {
  const { snap } = c;
  const { tf, setTf } = c;
  const { q, type, st, vendor, stuck: stuckF } = tf;
  const setQ = (v: string) => setTf({ ...tf, q: v });
  const setType = (v: 'all' | Kind) => setTf({ ...tf, type: v });
  const setSt = (v: 'open' | 'late' | 'done') => setTf({ ...tf, st: v });
  const setVendor = (v: string) => setTf({ ...tf, vendor: v });
  const today = D(snap.today);

  const rows: Row[] = useMemo(() => snap.items.map((i) => {
    const steps = i.steps ?? {};
    const list = stepsOf(i.kind);
    const firstOpen = list.find((s) => !steps[s]) ?? null;
    const dates = Object.values(steps).sort();
    const since = dates.length ? dates[dates.length - 1]! : i.pd;
    const late = i.delivered || i.hold ? 0 : Math.max(0, daysBetween(today, D(i.due)));
    const stuck = stuckOf(i);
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
    if (stuckF && r.stuck !== stuckF) return false;
    if (needle && !`${i.po} ${i.code} ${i.desc}`.toLowerCase().includes(needle)) return false;
    return true;
  }).sort((a, b) => (b.late - a.late) || (a.i.due < b.i.due ? -1 : a.i.due > b.i.due ? 1 : 0) || a.i.code.localeCompare(b.i.code));

  const chip = <T extends string>(cur: T, set: (v: T) => void, v: T, t: string, ic?: ReactNode) => (
    <button key={v} className="chip" aria-pressed={cur === v} onClick={() => set(v)}>{ic}{t}</button>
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
      <div className="sbox"><Search size={18} aria-hidden="true" /><input id="tq" type="search" placeholder="Search PO number, item code or product" value={q} autoComplete="off" onChange={(e) => setQ(e.target.value)} /></div>
      <div className="filters" role="group" aria-label="Type">{chip(type, setType, 'all', 'All')}{chip(type, setType, 'box', 'Cartons')}{chip(type, setType, 'label', 'Labels')}</div>
      <div className="filters" role="group" aria-label="Status">{chip(st, setSt, 'open', 'All open')}{chip(st, setSt, 'late', 'Late')}{chip(st, setSt, 'done', 'Delivered')}
        <Select id="tv" label="Vendor" className="vsel" value={vendor} onChange={setVendor} icon={<Truck size={16} aria-hidden="true" />}
          options={[{ value: 'all', label: 'All vendors' }, ...snap.vendors.map((v) => ({ value: v.key, label: v.name }))]} />
      </div>
      {vendor !== 'all' && <p className="tolink"><button className="btn sm" onClick={() => c.dlg({ t: 'tracker', vendor })}><Share2 size={16} aria-hidden="true" />Send tracker to {c.m.vname(vendor)}</button></p>}
      {st === 'late' && <p className="tolink"><button className="link" onClick={() => { c.go('today'); setTimeout(() => { const el = document.getElementById('delays'); el?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); el?.querySelector<HTMLElement>('h2')?.focus(); }, 60); }}>See why each item is late, worst first, on Today<ArrowRight size={16} aria-hidden="true" /></button></p>}
      {stuckF && <div className="filters"><button className="chip" aria-pressed="true" onClick={() => setTf({ ...tf, stuck: '' })}>{stuckF}<X size={16} aria-hidden="true" /><span className="sr"> Clear this filter</span></button></div>}
      <p className="mut">{shown.length} item{shown.length === 1 ? '' : 's'}{shown.some((r) => r.late > 0) ? ` · ${shown.filter((r) => r.late > 0).length} late` : ''}</p>
      {!shown.length && <div className="card empty">No items match. Clear the search or pick another filter.</div>}
      {<div className="tk">{shown.map((r, n) => <TrackCard key={r.i.id} n={n} r={r} c={c} pend={pend} onToggle={toggle} />)}</div>}
    </>
  );
}

function TrackCard({ r, c, pend, onToggle, n: idx }: { n: number; r: Row; c: Ctx; pend: Record<string, boolean>; onToggle: (i: UItem, s: string, d: boolean) => void }) {
  const { i } = r;
  const steps = i.steps ?? {};
  const canTick = i.stage === 'in_production' && !i.delivered;
  const list = stepsOf(i.kind);
  return (
    <article className={`tkc ${r.late > 0 ? 'late' : ''}`} aria-label={`${i.code} on ${i.po}`} style={{ '--i': Math.min(idx, 6) } as React.CSSProperties}>
      <div className="tkh">
        <div className="grow">
          <p><b>{i.code}</b> <span className="mut">{i.po} · {i.kind === 'box' ? 'Carton' : 'Label'} · {i.qty.toLocaleString('en-IN')} pcs</span></p>
          <small>{i.desc}</small>
        </div>
        <div className="tkd">
          {r.late > 0 ? <span className="tk-late tn"><b>{r.late}</b> day{r.late === 1 ? '' : 's'} late</span> : i.delivered ? <Pill cls="p-done">Delivered</Pill> : <Pill cls="p-ok">On track</Pill>}
          <small>Due {fmt(i.due)}{i.est ? ' (est.)' : ''}</small>
        </div>
      </div>
      <p className="tkstuck"><b>{r.stuck}</b>{!i.delivered && r.days > 0 ? <span className="mut"> · {r.days} day{r.days === 1 ? '' : 's'} since {Object.keys(steps).length ? 'last step' : 'PO date'}</span> : null}{i.vendor ? <span className="mut"> · {c.m.vname(i.vendor)}</span> : null}</p>
      <ol className="tksteps" aria-label={`Production steps for ${i.code}`}>
        {list.map((s, n) => {
          const k = `${i.id}|${s}`;
          const isOn = (name: string) => (`${i.id}|${name}` in pend ? pend[`${i.id}|${name}`]! : !!steps[name]);
          const on = isOn(s);
          const missing = list.slice(0, n).find((x) => !isOn(x));
          const later = list.slice(n + 1).find((x) => isOn(x));
          const hint = !canTick ? 'Opens once the PO is sent to the vendor' : on ? (later ? `Untick ${later} first` : '') : (missing ? `Finish ${missing} first` : '');
          const enabled = canTick && !hint;
          return (
            <li key={s}>
              <label className={`tkstep ${on ? 'on' : ''} ${enabled ? '' : 'off'} ${pend[k] ? 'just' : ''}`} title={hint || undefined}>
                <input type="checkbox" checked={on} disabled={!enabled} onChange={(e) => onToggle(i, s, e.target.checked)} aria-describedby={hint ? `${k}-h` : undefined} />
                <span className="cbx" aria-hidden="true">{on ? <Check size={16} strokeWidth={3} /> : !enabled ? <Lock size={13} /> : null}</span>
                <span className="tkt"><span className="tkname">{s}</span><span className="tkdate">{steps[s] ? fmt(steps[s]) : on ? 'Saving…' : ''}</span></span>
                {hint && <span id={`${k}-h`} className="sr">{hint}</span>}
              </label>
            </li>
          );
        })}
      </ol>
      {!canTick && !i.delivered && <small className="mut">Steps open once the PO has been sent to the vendor.</small>}
    </article>
  );
}
