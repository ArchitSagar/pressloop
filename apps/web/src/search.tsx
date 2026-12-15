import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CalendarCheck, FileText, Inbox as InboxIcon, ListChecks, Package, Search as SearchIcon, Settings as SettingsIcon, Table2, BarChart3, Truck, Mail, X } from 'lucide-react';
import type { Ctx, View } from './ctx';
import { exitThen } from './ui';

interface Hit { id: string; group: string; title: string; sub: string; icon: ReactNode; run: () => void }

const PAGES: [View, string, ReactNode][] = [
  ['today', 'Today', <CalendarCheck size={18} />], ['pos', 'POs', <FileText size={18} />], ['tracker', 'Tracker', <ListChecks size={18} />],
  ['sheet', 'Progress sheet', <Table2 size={18} />], ['inbox', 'Inbox', <InboxIcon size={18} />], ['vendors', 'Vendors', <Truck size={18} />],
  ['insights', 'Insights', <BarChart3 size={18} />], ['settings', 'Settings', <SettingsIcon size={18} />],
];

function useHits(c: Ctx, q: string, done: () => void): Hit[] {
  return useMemo(() => {
    const { snap, m } = c;
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    const has = (s: string) => { const l = s.toLowerCase(); return terms.every((t) => l.includes(t)); };
    const out: Hit[] = [];
    const go = (fn: () => void) => () => { done(); fn(); };
    if (!terms.length) {
      PAGES.forEach(([v, l, ic]) => out.push({ id: 'pg' + v, group: 'Go to', title: l, sub: '', icon: ic, run: go(() => c.go(v)) }));
      return out;
    }
    m.pos.filter((p) => has(p.id + ' ' + p.items.map((i) => i.code).join(' '))).slice(0, 5).forEach((p) =>
      out.push({ id: 'po' + p.id, group: 'POs', title: p.id, sub: `${p.items.length} items`, icon: <FileText size={18} />, run: go(() => c.go('po', p.id)) }));
    snap.items.filter((i) => has(`${i.code} ${i.desc} ${i.po} ${m.vname(i.vendor)}`)).slice(0, 8).forEach((i) =>
      out.push({ id: 'it' + i.id, group: 'Items', title: `${i.code} · ${i.desc}`, sub: `${i.po}${i.vendor ? ' · ' + m.vname(i.vendor) : ''}`, icon: <Package size={18} />, run: go(() => c.go('po', i.po)) }));
    snap.vendors.filter((v) => has(`${v.name} ${v.email}`)).slice(0, 5).forEach((v) =>
      out.push({ id: 'vn' + v.key, group: 'Vendors', title: v.name, sub: v.email || (v.kind === 'box' ? 'Cartons' : 'Labels'), icon: <Truck size={18} />,
        run: go(() => { c.setTf({ q: '', type: 'all', st: 'open', vendor: v.key, stuck: '' }); c.go('tracker'); }) }));
    snap.inbox.filter((x) => has(`${x.subject} ${x.from} ${x.body}`)).slice(0, 5).forEach((x) =>
      out.push({ id: 'ib' + x.id, group: 'Emails', title: x.subject || '(no subject)', sub: x.from, icon: <Mail size={18} />, run: go(() => c.go('inbox')) }));
    PAGES.filter(([, l]) => has(l)).forEach(([v, l, ic]) => out.push({ id: 'pg' + v, group: 'Go to', title: l, sub: '', icon: ic, run: go(() => c.go(v)) }));
    return out;
  }, [q, c, done]);
}

function List({ hits, cur, setCur, q, id }: { hits: Hit[]; cur: number; setCur: (n: number) => void; q: string; id: string }) {
  useEffect(() => { document.getElementById(`${id}-opt-${cur}`)?.scrollIntoView({ block: 'nearest' }); }, [cur, id]);
  let last = '';
  return (
    <div id={`${id}-list`} role="listbox" aria-label="Search results" className="gslist">
      {hits.map((h, n) => {
        const head = h.group !== last ? <div className="gsg" role="presentation" key={'g' + h.group}>{h.group}</div> : null;
        last = h.group;
        return [head, <div key={h.id} id={`${id}-opt-${n}`} role="option" aria-selected={n === cur} className="gsopt" onMouseEnter={() => setCur(n)} onClick={h.run}>
          <span className="gsi" aria-hidden="true">{h.icon}</span><span className="grow"><b>{h.title}</b>{h.sub && <small>{h.sub}</small>}</span></div>];
      })}
      {!hits.length && <p className="mut gsempty">Nothing found for “{q}”. Try a PO number, an item code like PIC8201, or a vendor name.</p>}
    </div>
  );
}

const PLACEHOLDER = 'Search POs, item codes, vendors, emails';

/** Desktop: the one search box in the page header. Its results open right under it. */
export function SearchBar({ c, inputRef }: { c: Ctx; inputRef: React.RefObject<HTMLInputElement> }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [cur, setCur] = useState(0);
  const done = useMemo(() => () => { setOpen(false); setQ(''); inputRef.current?.blur(); }, [inputRef]);
  const hits = useHits(c, q, done);
  useEffect(() => setCur(0), [q]);
  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setCur((n) => Math.min(hits.length - 1, n + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setCur((n) => Math.max(0, n - 1)); }
    else if (e.key === 'Enter' && hits[cur]) { e.preventDefault(); hits[cur]!.run(); }
    else if (e.key === 'Escape') { done(); }
  };
  return (
    <div className="sbwrap only-desk" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false); }}>
      <div className="deskbar"><SearchIcon size={18} aria-hidden="true" />
        <input ref={inputRef} role="combobox" aria-expanded={open} aria-controls="gsb-list" aria-activedescendant={open && hits[cur] ? `gsb-opt-${cur}` : undefined}
          aria-label="Search POs, item codes, descriptions, vendors and emails" placeholder={PLACEHOLDER} value={q} autoComplete="off"
          onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onKeyDown={key} />
        <kbd>Ctrl K</kbd></div>
      {open && <div className="gspanel" tabIndex={-1} onMouseDown={(e) => e.preventDefault()}><List hits={hits} cur={cur} setCur={setCur} q={q} id="gsb" /></div>}
    </div>
  );
}

/** Phone: a search sheet that opens from the header icon. */
export function GlobalSearch({ c, onClose }: { c: Ctx; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [q, setQ] = useState('');
  const [cur, setCur] = useState(0);
  const close = useCallback(() => exitThen(ref.current, onClose), [onClose]);
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); }, []);
  const hits = useHits(c, q, onClose);
  useEffect(() => setCur(0), [q]);
  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setCur((n) => Math.min(hits.length - 1, n + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setCur((n) => Math.max(0, n - 1)); }
    else if (e.key === 'Enter' && hits[cur]) { e.preventDefault(); hits[cur]!.run(); }
  };
  return (
    <dialog ref={ref} className="gsd" aria-label="Search PressLoop" onClose={onClose} onCancel={(e) => { e.preventDefault(); close(); }} onClick={(e) => { if (e.target === ref.current) close(); }}>
      <div className="gsbox"><SearchIcon size={20} aria-hidden="true" />
        <input autoFocus role="combobox" aria-expanded="true" aria-controls="gs-list" aria-activedescendant={hits[cur] ? `gs-opt-${cur}` : undefined}
          aria-label="Search POs, item codes, descriptions, vendors and emails" placeholder={PLACEHOLDER} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={key} autoComplete="off" />
        <button className="ib" aria-label="Close search" onClick={close}><X size={20} aria-hidden="true" /></button></div>
      <List hits={hits} cur={cur} setCur={setCur} q={q} id="gs" />
    </dialog>
  );
}
