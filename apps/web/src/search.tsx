import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CalendarCheck, FileText, Inbox as InboxIcon, ListChecks, Package, Search as SearchIcon, Settings as SettingsIcon, Table2, BarChart3, Truck, Mail } from 'lucide-react';
import type { Ctx, View } from './ctx';

interface Hit { id: string; group: string; title: string; sub: string; icon: ReactNode; run: () => void }

const PAGES: [View, string, ReactNode][] = [
  ['today', 'Today', <CalendarCheck size={18} />], ['pos', 'POs', <FileText size={18} />], ['tracker', 'Tracker', <ListChecks size={18} />],
  ['sheet', 'Progress sheet', <Table2 size={18} />], ['inbox', 'Inbox', <InboxIcon size={18} />], ['vendors', 'Vendors', <Truck size={18} />],
  ['insights', 'Insights', <BarChart3 size={18} />], ['settings', 'Settings', <SettingsIcon size={18} />],
];

/** Search over everything the app holds: POs, items, vendors, emails and pages. Opens with Ctrl+K or the search button. */
export function GlobalSearch({ c, onClose }: { c: Ctx; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [q, setQ] = useState('');
  const [cur, setCur] = useState(0);
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); }, []);

  const hits: Hit[] = useMemo(() => {
    const { snap, m } = c;
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    const has = (s: string) => { const l = s.toLowerCase(); return terms.every((t) => l.includes(t)); };
    const out: Hit[] = [];
    const go = (fn: () => void) => () => { onClose(); fn(); };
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
  }, [q, c, onClose]);

  useEffect(() => setCur(0), [q]);
  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setCur((n) => Math.min(hits.length - 1, n + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setCur((n) => Math.max(0, n - 1)); }
    else if (e.key === 'Enter' && hits[cur]) { e.preventDefault(); hits[cur]!.run(); }
  };
  useEffect(() => { document.getElementById('gs-opt-' + cur)?.scrollIntoView({ block: 'nearest' }); }, [cur]);

  let last = '';
  return (
    <dialog ref={ref} className="gsd" aria-label="Search PressLoop" onClose={onClose} onCancel={onClose} onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="gsbox"><SearchIcon size={20} aria-hidden="true" />
        <input autoFocus role="combobox" aria-expanded="true" aria-controls="gs-list" aria-activedescendant={hits[cur] ? 'gs-opt-' + cur : undefined} aria-label="Search POs, item codes, descriptions, vendors and emails"
          placeholder="Search POs, item codes, vendors, emails" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={key} autoComplete="off" />
        <kbd>Esc</kbd></div>
      <div id="gs-list" role="listbox" className="gslist">
        {hits.map((h, n) => {
          const head = h.group !== last ? <div className="gsg" role="presentation" key={'g' + h.group}>{h.group}</div> : null;
          last = h.group;
          return [head, <div key={h.id} id={'gs-opt-' + n} role="option" aria-selected={n === cur} className="gsopt" onMouseEnter={() => setCur(n)} onClick={h.run}>
            <span className="gsi" aria-hidden="true">{h.icon}</span><span className="grow"><b>{h.title}</b>{h.sub && <small>{h.sub}</small>}</span></div>];
        })}
        {!hits.length && <p className="mut gsempty">Nothing found for “{q}”. Try a PO number, an item code like PIC8201, or a vendor name.</p>}
      </div>
    </dialog>
  );
}
