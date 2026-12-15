import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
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

/** Name of the step a job is on now, for the card header. */
export function nowStep(j: Job, m: Model): string {
  const vend = m.vname(j.open[0]?.vendor ?? j.items[0]?.vendor ?? null) || 'vendor';
  const nm = stepNames(j.kind, vend);
  return j.who === 'done' ? 'Done' : nm[j.step] ?? '';
}

export function PoCard({ p, m, onOpen }: { p: PoInfo; m: Model; onOpen: (id: string) => void }) {
  return (
    <button type="button" className="pocard" onClick={() => onOpen(p.id)}>
      <span className="h"><b>{p.id}</b><PoPill p={p} /></span>
      <span className="pc-meta mut tn">{p.items.length} items · due {fmt(p.due)}{p.est ? ' (est.)' : ''}</span>
      {p.jobs.filter((j) => j.who !== 'done' || p.st === 'done').map((j) => {
        const stuck = j.late > 0 || j.who === 'hold';
        return (
          <span className="job" key={j.key}>
            <span className="jt"><b>{KN[j.kind]}</b><span className={`jnow ${stuck ? 'stuck' : ''}`}>{stuck && <AlertTriangle size={13} aria-hidden="true" />}{nowStep(j, m)}</span></span>
            <Stepper j={j} mode="compact" m={m} />
            <span className="jmsg mut">{j.msg}</span>
          </span>
        );
      })}
    </button>
  );
}

/* ---------- Motion helpers. Rules in docs/design/motion-audit.md ---------- */

export const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

const INTRO_KEY = 'pl-intro';
/** True only for the first app load of a browser session: row stagger and count-up play then, never on later visits. */
export const motion = { intro: (() => { try { return !sessionStorage.getItem(INTRO_KEY); } catch { return false; } })() };
export function endIntro() { motion.intro = false; try { sessionStorage.setItem(INTRO_KEY, '1'); } catch { /* private mode */ } }

/** Play the element's exit animation (CSS on [data-closing]) and then run done. Immediate with reduced motion. */
export function exitThen(el: HTMLElement | null, done: () => void) {
  if (el?.hasAttribute('data-closing')) return; // already leaving
  if (!el || still()) { done(); return; }
  el.setAttribute('data-closing', '');
  let fired = false;
  const fin = () => { if (fired) return; fired = true; el.removeEventListener('animationend', onEnd); done(); };
  const onEnd = (e: AnimationEvent) => { if (e.target === el) fin(); };
  el.addEventListener('animationend', onEnd);
  window.setTimeout(fin, 260); // in case the animation never runs (hidden element, old browser)
}

/** Dialog that plays its exit on Close, Esc and backdrop click. Footer buttons that unmount it directly close instantly. */
export function Dlg({ title, children, foot, onClose }: { title: string; children: ReactNode; foot: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = useCallback(() => exitThen(ref.current, onClose), [onClose]);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    (d.querySelector<HTMLElement>('[data-autofocus]') ?? d.querySelector<HTMLElement>('#dlgt'))?.focus();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby="dlgt" onClose={onClose} onCancel={(e) => { e.preventDefault(); close(); }}>
      <div className="dh"><h2 id="dlgt" tabIndex={-1}>{title}</h2><button type="button" className="ib" aria-label="Close" onClick={close}><X size={20} aria-hidden="true" /></button></div>
      <div className="db">{children}</div>
      <div className="df">{foot}</div>
    </dialog>
  );
}

/**
 * A number that counts to its new value in 220 ms (ease-out cubic). It counts up from 0 only on the first load of a
 * session; on later visits it shows the value at once, and it animates only when the value changes in front of you.
 * Frames write textContent directly, so React does not re-render 13 times per count. Tabular figures keep the width steady.
 */
export function Num({ n }: { n: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const a = shown.current ?? (motion.intro && !still() ? 0 : n);
    const set = (v: number) => { shown.current = v; el.textContent = String(v); };
    if (still() || a === n) { set(n); return; }
    set(a);
    let raf = 0; const t0 = performance.now();
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / 220);
      set(Math.round(a + (n - a) * (1 - Math.pow(1 - k, 3))));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf); // a newer value continues from wherever this count got to
  }, [n]);
  return <span ref={ref} />;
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

/**
 * Dialog (a bottom sheet on phones) whose footer buttons also play the exit. foot gets close(after): the sheet leaves,
 * then after runs. Close, Esc and backdrop click close without running anything.
 */
export function Sheet({ title, children, foot, onClose }: { title: string; children: ReactNode; foot: (close: (after?: () => void) => void) => ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = useCallback((after?: () => void) => exitThen(ref.current, () => { after?.(); onClose(); }), [onClose]);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    d.querySelector<HTMLElement>('input:checked, input, button')?.focus();
  }, []);
  return (
    <dialog ref={ref} className="fsheet" aria-labelledby="sht" onClose={onClose} onCancel={(e) => { e.preventDefault(); close(); }} onClick={(e) => { if (e.target === ref.current) close(); }}>
      <div className="bs-grab" aria-hidden="true" />
      <div className="dh"><h2 id="sht">{title}</h2><button type="button" className="ib" aria-label="Close" onClick={() => close()}><X size={20} aria-hidden="true" /></button></div>
      <div className="db">{children}</div>
      <div className="df">{foot(close)}</div>
    </dialog>
  );
}

/** Bottom sheet on phones for the sections that do not fit in the tab bar. */
export function MoreSheet({ items, current, onPick, onClose }: { items: [string, string, ReactNode][]; current: string; onPick: (k: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = useCallback(() => exitThen(ref.current, onClose), [onClose]);
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); d.querySelector<HTMLElement>('a')?.focus(); }, []);
  return (
    <dialog ref={ref} className="bsheet" aria-labelledby="moret" onClose={onClose} onCancel={(e) => { e.preventDefault(); close(); }} onClick={(e) => { if (e.target === ref.current) close(); }}>
      <div className="bs-grab" aria-hidden="true" />
      <div className="dh"><h2 id="moret">More</h2><button type="button" className="ib" aria-label="Close" onClick={close}><X size={20} aria-hidden="true" /></button></div>
      <nav aria-label="More sections"><ul className="bs-list">{items.map(([k, l, ic]) => (
        <li key={k}><a href={`#${k}`} aria-current={current === k ? 'page' : undefined} onClick={(e) => { e.preventDefault(); onPick(k); }}><span aria-hidden="true">{ic}</span>{l}</a></li>))}</ul></nav>
    </dialog>
  );
}
