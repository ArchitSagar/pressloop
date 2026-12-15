import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Info, PauseCircle, X } from 'lucide-react';
import { fmt, KN, stepNames, type Job, type Model, type PoInfo } from './model';
import type { UItem } from './store';

export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export function mailTableHtml(cols: string[], rows: (string | number)[][]): string {
  const th = 'style="background:#c8c8c8;border:1px solid #333;padding:4px 8px;font:bold 13px Arial,sans-serif;text-align:left"';
  const td = 'style="border:1px solid #333;padding:3px 8px;font:13px Arial,sans-serif;vertical-align:top"';
  return `<table cellspacing="0" cellpadding="0" style="border-collapse:collapse;border:1px solid #333"><thead><tr>${cols.map((c) => `<th ${th}>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((c) => `<td ${td}${typeof c === 'number' ? ' align="right"' : ''}>${typeof c === 'number' ? c.toLocaleString('en-IN') : esc(c)}</td>`).join('')}</tr>`)
    .join('')}</tbody></table>`;
}
export const mailHtml = (intro: string, cols: string[], rows: (string | number)[][], outro: string) =>
  `<div style="font:14px Arial,sans-serif"><p>${esc(intro).replace(/\n/g, '<br>')}</p>${mailTableHtml(cols, rows)}<p>${esc(outro).replace(/\n/g, '<br>')}</p></div>`;

const PILL_ICON: Record<string, ReactNode> = {
  'p-late': <AlertTriangle size={13} aria-hidden="true" />, 'p-soon': <Clock size={13} aria-hidden="true" />, 'p-ok': <CheckCircle2 size={13} aria-hidden="true" />,
  'p-done': <CheckCircle2 size={13} aria-hidden="true" />, 'p-hold': <PauseCircle size={13} aria-hidden="true" />, 'p-info': <Info size={13} aria-hidden="true" />,
};
export function Pill({ cls, children }: { cls: string; children: ReactNode }) {
  return <span className={`pill ${cls}`}>{PILL_ICON[cls]}{children}</span>;
}

export function PoPill({ p }: { p: PoInfo }) {
  if (p.st === 'late') return <Pill cls="p-late">Late {p.late} day{p.late > 1 ? 's' : ''}</Pill>;
  if (p.st === 'soon') return <Pill cls="p-soon">{p.dd === 0 ? 'Due today' : `Due in ${p.dd} day${p.dd > 1 ? 's' : ''}`}</Pill>;
  if (p.st === 'hold') return <Pill cls="p-hold">On hold</Pill>;
  if (p.st === 'done') return <Pill cls="p-done">Delivered</Pill>;
  return <Pill cls="p-ok">On track</Pill>;
}

export function ItemPill({ i, m }: { i: UItem; m: Model }) {
  if (i.delivered) return <Pill cls="p-done">Delivered</Pill>;
  if (i.hold) return <Pill cls="p-hold">On hold</Pill>;
  const d = m.days(i.due);
  if (d > 0) return <Pill cls="p-late">Late {d} day{d > 1 ? 's' : ''}</Pill>;
  if (d >= -3) return <Pill cls="p-soon">{d === 0 ? 'Due today' : `Due in ${-d} day${d < -1 ? 's' : ''}`}</Pill>;
  return <Pill cls="p-ok">On track</Pill>;
}

export function Stepper({ j, mode, m }: { j: Job; mode: 'compact' | 'full'; m: Model }) {
  const vend = m.vname(j.open[0]?.vendor ?? j.items[0]?.vendor ?? null) || 'vendor';
  const nm = stepNames(j.kind, vend);
  const cur = j.who === 'done' ? nm.length : j.step;
  const stuck = j.late > 0 || j.who === 'hold';
  return (
    <ol className={`steps ${mode}`} aria-label={`${KN[j.kind]} progress`}>
      {nm.map((n, i) => {
        const c = i < cur ? 'done' : i === cur ? (stuck ? 'stuck' : 'now') : '';
        const t = i < cur ? 'done' : i === cur ? (stuck ? 'stuck here' : 'current') : 'to do';
        return (
          <li key={n} className={c} aria-current={c === 'now' || c === 'stuck' ? 'step' : undefined}>
            <i aria-hidden="true" />
            <span className="lab" title={c === 'stuck' ? `${n}: stuck here` : n}>{c === 'stuck' && <AlertTriangle size={12} aria-hidden="true" />}{n}<span className="sr"> ({t})</span></span>
          </li>
        );
      })}
    </ol>
  );
}

export const whoTxt = (j: Job) => (j.who === 'you' ? 'You' : j.who === 'biodeal' ? 'Biodeal' : j.who === 'hold' ? 'On hold' : j.who === 'done' ? 'Done' : 'Vendor');

export function PoCard({ p, m, onOpen }: { p: PoInfo; m: Model; onOpen: (id: string) => void }) {
  return (
    <button className="pocard" onClick={() => onOpen(p.id)}>
      <div className="h"><b>{p.id}</b><PoPill p={p} /></div>
      <div className="mut">{p.items.length} items · due {fmt(p.due)}{p.est ? ' (estimated)' : ' (from PO)'}</div>
      {p.jobs.filter((j) => j.who !== 'done' || p.st === 'done').map((j) => (
        <div className="job" key={j.key}>
          <div className="jt"><b>{KN[j.kind]}</b><span className="mut">{j.msg}</span></div>
          <Stepper j={j} mode="compact" m={m} />
        </div>
      ))}
    </button>
  );
}

export function Dlg({ title, children, foot, onClose }: { title: string; children: ReactNode; foot: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    (d.querySelector<HTMLElement>('[data-autofocus]') ?? d.querySelector<HTMLElement>('#dlgt'))?.focus();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby="dlgt" onClose={onClose} onCancel={onClose}>
      <div className="dh"><h2 id="dlgt" tabIndex={-1}>{title}</h2><button type="button" className="ib" aria-label="Close" onClick={onClose}><X size={20} aria-hidden="true" /></button></div>
      <div className="db">{children}</div>
      <div className="df">{foot}</div>
    </dialog>
  );
}

const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A number that counts to its new value in 220 ms. Tabular figures keep the width steady. */
export function Num({ n }: { n: number }) {
  const [v, setV] = useState(() => (still() ? n : 0));
  const from = useRef(v);
  useEffect(() => {
    const a = from.current;
    if (still() || a === n) { setV(n); from.current = n; return; }
    let raf = 0; const t0 = performance.now();
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / 220);
      setV(Math.round(a + (n - a) * (1 - Math.pow(1 - k, 3))));
      if (k < 1) raf = requestAnimationFrame(tick); else from.current = n;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [n]);
  return <>{v}</>;
}

/** Placeholder lines while something loads. Screen readers hear the label once. */
export function Skeleton({ label = 'Loading', lines = 3 }: { label?: string; lines?: number }) {
  return (
    <div className="skel" role="status" aria-live="polite">
      <span className="sr">{label}…</span>
      {Array.from({ length: lines }, (_, n) => <span key={n} className="sk" aria-hidden="true" style={{ width: `${[92, 76, 84, 58, 70][n % 5]}%` }} />)}
    </div>
  );
}

/** Whole-page placeholder for the first load. */
export function PageSkeleton() {
  return (
    <div className="pgskel" role="status" aria-live="polite">
      <span className="sr">Loading PressLoop…</span>
      <span className="sk sk-h" aria-hidden="true" />
      <span className="sk sk-s" aria-hidden="true" />
      {[0, 1, 2, 3, 4].map((n) => <span key={n} className="sk sk-row" aria-hidden="true" />)}
    </div>
  );
}

/** Bottom sheet on phones for the sections that do not fit in the tab bar. */
export function MoreSheet({ items, current, onPick, onClose }: { items: [string, string, ReactNode][]; current: string; onPick: (k: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); d.querySelector<HTMLElement>('a')?.focus(); }, []);
  return (
    <dialog ref={ref} className="bsheet" aria-labelledby="moret" onClose={onClose} onCancel={onClose} onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="bs-grab" aria-hidden="true" />
      <div className="dh"><h2 id="moret">More</h2><button type="button" className="ib" aria-label="Close" onClick={onClose}><X size={20} aria-hidden="true" /></button></div>
      <nav aria-label="More sections"><ul className="bs-list">{items.map(([k, l, ic]) => (
        <li key={k}><a href={`#${k}`} aria-current={current === k ? 'page' : undefined} onClick={(e) => { e.preventDefault(); onPick(k); }}><span aria-hidden="true">{ic}</span>{l}</a></li>))}</ul></nav>
    </dialog>
  );
}
