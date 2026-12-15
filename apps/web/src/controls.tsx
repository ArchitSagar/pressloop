import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { D, add, iso } from './model';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const longDate = (s: string) => {
  const d = D(s);
  return `${SHORT[d.getUTCDay()]} ${d.getUTCDate()} ${MON3[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};

/** Date field with quick picks and an inline month calendar. */
export function DatePick({ id, value, onChange, base, min, quick = [3, 7, 14], autoFocus }: {
  autoFocus?: boolean; id: string; value: string; onChange: (v: string) => void; base: string; min?: string; quick?: number[];
}) {
  const [open, setOpen] = useState(false);
  const start = D(value || base);
  const [ym, setYm] = useState({ y: start.getUTCFullYear(), m: start.getUTCMonth() });
  const first = new Date(Date.UTC(ym.y, ym.m, 1));
  const lead = (first.getUTCDay() + 6) % 7; // Monday first
  const count = new Date(Date.UTC(ym.y, ym.m + 1, 0)).getUTCDate();
  const cells = useMemo(() => [...Array(lead).fill(null), ...Array.from({ length: count }, (_, n) => iso(new Date(Date.UTC(ym.y, ym.m, n + 1))))], [lead, count, ym]);
  const step = (n: number) => setYm((p) => { const d = new Date(Date.UTC(p.y, p.m + n, 1)); return { y: d.getUTCFullYear(), m: d.getUTCMonth() }; });
  const pick = (v: string) => { onChange(v); const d = D(v); setYm({ y: d.getUTCFullYear(), m: d.getUTCMonth() }); };
  return (
    <div className="dp">
      <button type="button" id={id} data-autofocus={autoFocus ? "" : undefined} className="field" aria-expanded={open} onClick={() => setOpen(!open)}>
        <CalendarDays size={18} aria-hidden="true" /><span>{value ? longDate(value) : 'Pick a date'}</span><ChevronDown size={18} aria-hidden="true" className="chev" />
      </button>
      <div className="quick" role="group" aria-label="Quick picks">
        {quick.map((n) => {
          const v = add(base, n);
          return <button key={n} type="button" className="chip" aria-pressed={value === v} onClick={() => pick(v)}>+{n} days</button>;
        })}
      </div>
      {open && (
        <div className="cal" role="group" aria-label="Choose a date">
          <div className="calh">
            <button type="button" className="ib" aria-label="Previous month" onClick={() => step(-1)}><ChevronLeft size={18} aria-hidden="true" /></button>
            <b>{MONTHS[ym.m]} {ym.y}</b>
            <button type="button" className="ib" aria-label="Next month" onClick={() => step(1)}><ChevronRight size={18} aria-hidden="true" /></button>
          </div>
          <div className="calg" role="grid">
            {DAYS.map((d) => <span key={d} className="wd" role="columnheader">{d}</span>)}
            {cells.map((c, n) => c === null ? <span key={'e' + n} /> : (
              <button key={c} type="button" role="gridcell" className={`day ${c === base ? 'today' : ''}`} aria-pressed={c === value} aria-label={longDate(c)}
                disabled={!!min && c < min} onClick={() => { pick(c); setOpen(false); }}>{D(c).getUTCDate()}</button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export interface Opt { value: string; label: string }

/** Styled listbox select. Replaces the browser's native select. */
export function Select({ id, value, options, onChange, label, className = '', icon }: {
  id?: string; value: string; options: Opt[]; onChange: (v: string) => void; label: string; className?: string; icon?: ReactNode;
}) {
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const [pos, setPos] = useState({ top: 0, left: 0, width: 0, up: false, originX: 0 });
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const cur = options.find((o) => o.value === value);

  const show = () => {
    const r = btn.current!.getBoundingClientRect();
    const need = Math.min(options.length * 44 + 8, 280);
    const up = r.bottom + need > innerHeight - 8 && r.top > need;
    const w = Math.max(r.width, 180);
    const left = Math.max(8, Math.min(r.left, innerWidth - w - 8));
    // The list grows out of the trigger: origin is the trigger's centre, on the edge that touches it.
    setPos({ top: up ? r.top - 4 : r.bottom + 4, left, width: w, up, originX: r.left + r.width / 2 - left });
    setHi(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const close = () => { setOpen(false); btn.current?.focus(); };
  const choose = (v: string) => { onChange(v); close(); };

  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (!list.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false); };
    const away = () => setOpen(false);
    document.addEventListener('pointerdown', down);
    addEventListener('resize', away);
    addEventListener('scroll', away, true);
    return () => { document.removeEventListener('pointerdown', down); removeEventListener('resize', away); removeEventListener('scroll', away, true); };
  }, [open]);
  useEffect(() => { if (open) list.current?.focus(); }, [open]);

  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(options.length - 1, h + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
    else if (e.key === 'Home') { e.preventDefault(); setHi(0); }
    else if (e.key === 'End') { e.preventDefault(); setHi(options.length - 1); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(options[hi]!.value); }
    else if (e.key === 'Tab') setOpen(false);
  };

  return (
    <>
      <button ref={btn} id={id} type="button" className={`field select ${className}`} aria-label={label} aria-haspopup="listbox" aria-expanded={open} aria-controls={uid}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={(e) => { if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); show(); } }}>
        {icon}<span>{cur?.label ?? 'Choose'}</span><ChevronDown size={18} aria-hidden="true" className="chev" />
      </button>
      {open && (
        <ul ref={list} id={uid} role="listbox" tabIndex={-1} aria-label={label} aria-activedescendant={`${uid}-${hi}`} className="pop" onKeyDown={key}
          style={{ left: pos.left, minWidth: pos.width, ...(pos.up ? { bottom: innerHeight - pos.top } : { top: pos.top }), ...({ '--origin': `${Math.round(pos.originX)}px ${pos.up ? '100%' : '0'}` } as React.CSSProperties) }}>
          {options.map((o, n) => (
            <li key={o.value} id={`${uid}-${n}`} role="option" aria-selected={o.value === value} className={n === hi ? 'hi' : ''}
              onPointerEnter={() => setHi(n)} onClick={() => choose(o.value)}>
              <span>{o.label}</span>{o.value === value && <Check size={16} aria-hidden="true" />}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Single choice shown as chips. Good for a handful of options. */
export function Choice({ value, options, onChange, label }: { value: string; options: Opt[]; onChange: (v: string) => void; label: string }) {
  return (
    <div className="chips" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className="chip" onClick={() => onChange(o.value)}>
          <span className="ck" aria-hidden="true">{value === o.value && <Check size={14} />}</span>{o.label}
        </button>
      ))}
    </div>
  );
}
