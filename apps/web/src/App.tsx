import { useMemo, useState } from 'react';
import { items, late, profit, inr, fmtDate, vendorName, stageLabel, steps, asOf, chaseHtml, type Item } from './data';

type Tab = 'today' | 'cartons' | 'labels';

function Stat({ n, label, tone }: { n: number | string; label: string; tone?: 'warn' }) {
  return <div className={`stat ${tone ?? ''}`}><b>{n}</b><span>{label}</span></div>;
}

function Today() {
  const [chase, setChase] = useState<string | null>(null);
  const lateItems = items.filter((i) => late(i) > 0);
  const byVendor = useMemo(() => {
    const m = new Map<string, Item[]>();
    for (const i of lateItems) m.set(i.vendor ?? '-', [...(m.get(i.vendor ?? '-') ?? []), i]);
    return [...m];
  }, [lateItems]);
  const needQuote = items.filter((i) => i.stage === 'need_quote');
  const quotesIn = items.filter((i) => i.stage === 'quotes_in');
  const artwork = items.filter((i) => i.stage === 'artwork_missing');
  const open = items.filter((i) => i.stage !== 'need_quote').length;
  return (
    <>
      <div className="stats">
        <Stat n={open} label="Open items" />
        <Stat n={lateItems.length} label="Late" tone={lateItems.length ? 'warn' : undefined} />
        <Stat n={needQuote.length} label="Need a quote" />
        <Stat n={artwork.length} label="Artwork missing" />
      </div>

      <section className="card">
        <h2>Chase today</h2>
        {byVendor.length === 0 && <p className="muted">Nothing is late.</p>}
        {byVendor.map(([v, rows]) => (
          <div className="row" key={v}>
            <div>
              <b>{vendorName(v)}</b>
              <div className="muted">{rows.length} items, longest {Math.max(...rows.map(late))} days late</div>
            </div>
            <button onClick={() => setChase(chase === v ? null : v)}>{chase === v ? 'Close' : 'Preview email'}</button>
            {chase === v && (
              <div className="preview" dangerouslySetInnerHTML={{ __html: chaseHtml(v, rows) }} />
            )}
          </div>
        ))}
      </section>

      <section className="card">
        <h2>Quotes to review</h2>
        {quotesIn.length === 0 && <p className="muted">No quotes waiting.</p>}
        {quotesIn.map((i) => (
          <div className="row" key={i.po + i.code}>
            <div>
              <b>{i.code}</b> <span className="muted">{i.desc}</span>
              <div className="muted">
                {i.quotes.map((q) => `${vendorName(q.vendor)} ${q.rate}`).join(' / ')}
              </div>
            </div>
            <div className="right">
              <b>{vendorName(i.vendor)}</b>
              <div className="muted">{reason(i)}</div>
            </div>
          </div>
        ))}
      </section>

      <section className="card">
        <h2>New items waiting for a quote request</h2>
        {needQuote.length === 0 && <p className="muted">All items have been sent out.</p>}
        {needQuote.map((i) => (
          <div className="row" key={i.po + i.code}>
            <div><b>{i.code}</b> <span className="muted">{i.desc}</span></div>
            <div className="right muted">{i.po} | {i.qty.toLocaleString('en-IN')} pcs</div>
          </div>
        ))}
      </section>

      {artwork.length > 0 && (
        <section className="card">
          <h2>Artwork needed from the customer</h2>
          {artwork.map((i) => (
            <div className="row" key={i.po + i.code}>
              <div><b>{i.code}</b> <span className="muted">{i.desc}</span></div>
              <div className="right muted">{i.po}</div>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

const reason = (i: Item) =>
  i.decidedBy === 'lowest-rate' ? 'lowest rate'
  : i.decidedBy === 'fewest-open-items' ? 'tie, fewer open items'
  : i.decidedBy === 'least-delay' ? 'tie, less delay'
  : i.decidedBy === 'manual-needed' ? 'tie, you pick'
  : i.decidedBy === 'usual-vendor' ? 'usual vendor' : (i.decidedBy ?? '');

function Table({ type }: { type: 'carton' | 'label' }) {
  const [lateOnly, setLateOnly] = useState(false);
  const [vendor, setVendor] = useState('');
  const all = items.filter((i) => i.type === type);
  const vendors = [...new Set(all.map((i) => i.vendor).filter(Boolean))] as string[];
  const rows = all.filter((i) => (!lateOnly || late(i) > 0) && (!vendor || i.vendor === vendor));
  return (
    <section className="card">
      <div className="filters">
        <label><input type="checkbox" checked={lateOnly} onChange={(e) => setLateOnly(e.target.checked)} /> Late only</label>
        <select value={vendor} onChange={(e) => setVendor(e.target.value)}>
          <option value="">All vendors</option>
          {vendors.map((v) => <option key={v} value={v}>{vendorName(v)}</option>)}
        </select>
        <span className="muted">{rows.length} items</span>
      </div>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>PO</th><th>Item</th><th>Qty</th><th>Due</th><th>Vendor</th><th>Status</th>
              {type === 'carton' && <th>Progress</th>}<th className="num">Profit</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((i) => {
              const p = profit(i);
              const d = late(i);
              return (
                <tr key={i.po + i.code}>
                  <td>{i.po}</td>
                  <td><b>{i.code}</b> {i.repeat ? <span className="tag">repeat</span> : <span className="tag new">new</span>}
                    <div className="muted desc">{i.desc}</div></td>
                  <td>{i.qty.toLocaleString('en-IN')}</td>
                  <td>{fmtDate(i.expected)}{d > 0 && <div className="latetxt">{d}d late</div>}</td>
                  <td>{vendorName(i.vendor)}</td>
                  <td>{stageLabel[i.stage]}</td>
                  {type === 'carton' && (
                    <td>
                      <div className="steps" title={i.doneSteps.join(', ') || 'Not started'}>
                        {steps.map((s) => <i key={s} className={i.doneSteps.includes(s) ? 'on' : ''} />)}
                      </div>
                    </td>
                  )}
                  <td className="num">{p == null ? '-' : inr(p)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function App() {
  const [tab, setTab] = useState<Tab>('today');
  const tabs: [Tab, string][] = [['today', 'Today'], ['cartons', 'Cartons'], ['labels', 'Labels']];
  return (
    <div className="app">
      <header>
        <h1>PressLoop</h1>
        <span className="muted">Demo data | as of {fmtDate(asOf)}</span>
      </header>
      <main>
        {tab === 'today' && <Today />}
        {tab === 'cartons' && <Table type="carton" />}
        {tab === 'labels' && <Table type="label" />}
      </main>
      <nav>
        {tabs.map(([k, l]) => (
          <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>
        ))}
      </nav>
    </div>
  );
}
