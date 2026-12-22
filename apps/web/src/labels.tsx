import { useMemo, useState, type ReactNode } from 'react';
import { Check, Download, FileText, FileUp, Pencil, Save, Send as SendIcon, TriangleAlert, X } from 'lucide-react';
import { cardPapers, cardToCsv, checkRate, flagText, parseCardCsv, priceLabel, type LabelPrice, type RateCard } from '@pressloop/core';
import type { OrderPdf } from '@pressloop/core/src/orderPdf';
import { Choice, Select } from './controls';
import type { Ctx } from './ctx';
import { D, inr } from './model';
import { getSettings, type LabelOrderSettings } from './settings';
import { Dlg, Pill } from './ui';
import type { Draft, UItem, Vendor } from './store';

const rs = (n: number | null | undefined) => (n == null ? '-' : '₹' + n);
const signed = (n: number) => `${n < 0 ? '-' : '+'}${inr(Math.abs(n))}`;
const Cancel = ({ c, label = 'Cancel' }: { c: Ctx; label?: string }) => <button className="btn" onClick={() => c.dlg(null)}><X size={18} aria-hidden="true" />{label}</button>;

// ---------- prices ----------

/** Paper last used for each item code, so a repeat label is priced without asking again. */
export const papersByCode = (items: UItem[]): Record<string, string> => Object.fromEntries(items.filter((i) => i.paper).map((i) => [i.code, i.paper!]));

/** What the customer's rate on the PO looks like next to the card and next to what the vendor will charge. */
export function PoRateCheck({ qty, poRate, cardRate, vendorRate, flag }: { qty: number; poRate: number; cardRate: number | null; vendorRate: number | null; flag?: string }) {
  const k = checkRate(poRate, cardRate, qty);
  const noMargin = vendorRate != null && poRate <= vendorRate;
  return (
    <>
      {cardRate == null && !flag ? null : flag ? <Pill cls="p-soon">{flag}</Pill>
        : k.state === 'ok' ? <Pill cls="p-ok">Matches the card</Pill>
          : <Pill cls={k.state === 'low' ? 'p-late' : 'p-soon'}>{k.state === 'low' ? 'Below' : 'Above'} the card, {signed(k.diff)}</Pill>}
      {noMargin && <small className="flag">{poRate < vendorRate ? `Loss of ${inr((vendorRate - poRate) * qty)}` : 'No profit'} at this rate</small>}
    </>
  );
}

/** Labels whose PO rate is not the customer's card rate. */
export const rateGaps = (its: UItem[]) => its.filter((i) => i.kind === 'label' && i.cardRate != null && checkRate(i.poRate, i.cardRate, i.qty).state !== 'ok');

function PaperPick({ card, value, onChange, label }: { card: RateCard | null; value: string; onChange: (v: string) => void; label: string }) {
  return <Select label={label} value={value} onChange={onChange} options={[{ value: '', label: 'Paper not set' }, ...(card ? cardPapers(card) : []).map((p) => ({ value: p, label: p }))]} />;
}

export function JobPick({ code, rep, onChange }: { code: string; rep: boolean; onChange: (rep: boolean) => void }) {
  return <Select label={`New or repeat for ${code}`} value={rep ? 'rep' : 'new'} onChange={(v) => onChange(v === 'rep')} options={[{ value: 'new', label: 'New' }, { value: 'rep', label: 'Repeat' }]} />;
}

/** How the vendor is told what kind of job this is. Repeat: they have the artwork. New: they send a proof first. */
export function jobText(its: { rep: boolean }[]): string {
  const n = its.filter((i) => i.rep).length;
  if (n && n === its.length) return 'These are all repeat jobs. You already have the artwork, so please match the previous supply. No approval is needed.';
  if (n) return 'There are two purchase orders in this email, one for the new items and one for the repeat items. Please send for approval only the new items. If you do not have their CDR files, please ask. For the repeat items you already have the artwork, so please match the previous supply.';
  return 'These are new items. The CDR files have already been sent. If you do not have them, please ask. Please send the items for approval before printing.';
}
export const REPEAT_LINE = 'ALL REPEAT JOBS//MAKE SURE TO MATCH PREVIOUS SUPPLY';

interface ReviewRow { rep: boolean; sr: number; code: string; desc: string; qty: number; poRate: number }
export type ReviewPrices = Record<number, LabelPrice>;

/** Prices for the labels of a PO that is not created yet, with the papers picked on screen on top of the remembered ones. */
export function reviewPrices(c: Ctx, rows: ReviewRow[], picked: Record<number, string>): ReviewPrices {
  const known = papersByCode(c.snap.items);
  return Object.fromEntries(rows.map((r) => [r.sr, priceLabel(c.snap.rateCard, { desc: r.desc, qty: r.qty, paper: picked[r.sr] ?? known[r.code] ?? null })]));
}

/** The label half of the PO check: paper, both card rates and the rate the customer wrote. */
export function LabelReview({ c, rows, prices, setPicked, setReps }: { setReps: (f: (p: Record<string, boolean>) => Record<string, boolean>) => void; c: Ctx; rows: ReviewRow[]; prices: ReviewPrices; setPicked: (f: (p: Record<number, string>) => Record<number, string>) => void }) {
  const card = c.snap.rateCard;
  const open = rows.filter((r) => prices[r.sr]!.flag === 'no-paper');
  const off = rows.filter((r) => { const p = prices[r.sr]!; return p.customer != null && checkRate(r.poRate, p.customer, r.qty).state !== 'ok'; });
  const diff = off.reduce((s, r) => s + checkRate(r.poRate, prices[r.sr]!.customer, r.qty).diff, 0);
  return (
    <section aria-label="Label rates" className="lrates">
      <h3>Label rates</h3>
      <div className="note"><p><b>{rows.every((r) => r.rep) ? 'All labels are repeat jobs.' : rows.every((r) => !r.rep) ? 'All labels are new.' : `${rows.filter((r) => r.rep).length} labels are repeat and ${rows.filter((r) => !r.rep).length} are new.`}</b> For a repeat the vendor is told that they already have the artwork. The app only knows labels ordered through it, so set older ones here. After the first order it remembers.</p>
        <div className="row">{[true, false].map((v) => <button key={String(v)} type="button" className="btn sm" disabled={rows.every((r) => r.rep === v)} onClick={() => setReps((x) => ({ ...x, ...Object.fromEntries(rows.map((r) => [r.code, v])) }))}><Check size={16} aria-hidden="true" />{v ? 'All repeat' : 'All new'}</button>)}</div></div>
      {!card && <div className="note"><b>No rate card is loaded.</b> Add it in <button className="link" onClick={() => c.go('settings')}>Settings, Label rates</button>, then the rates below fill in by themselves.</div>}
      {card && open.length > 0 && (
        <div className="note"><p><b>{open.length} label{open.length === 1 ? ' does' : 's do'} not say which paper to use.</b> Set all of them, or pick one by one below. The app remembers it for repeat orders.</p>
          <div className="row">{cardPapers(card).map((p) => <button key={p} type="button" className="btn sm" onClick={() => setPicked((x) => ({ ...x, ...Object.fromEntries(open.map((r) => [r.sr, p])) }))}><Check size={16} aria-hidden="true" />All {p}</button>)}</div></div>)}
      {off.length > 0 && <div className="note"><b>{off.length} rate{off.length === 1 ? '' : 's'} on this PO differ{off.length === 1 ? 's' : ''} from the {c.snap.customerName} card</b>, {signed(diff)} in total before tax. Settle this with them.</div>}
      <table className="resp"><thead><tr><th>Label</th><th>Job</th><th className="num">Qty</th><th>Paper</th><th className="num">PO rate</th><th className="num">Card rate</th><th className="num">Vendor rate</th><th>Check</th></tr></thead><tbody>
        {rows.map((r) => { const p = prices[r.sr]!; return (
          <tr key={r.sr}>
            <td><b>{r.code}</b><small>{r.desc}</small></td><td data-l="Job"><JobPick code={r.code} rep={r.rep} onChange={(v) => setReps((x) => ({ ...x, [r.code]: v }))} /></td><td className="num" data-l="Qty">{r.qty.toLocaleString('en-IN')}</td>
            <td data-l="Paper"><PaperPick card={card} label={`Paper for ${r.code}`} value={p.paper ?? ''} onChange={(v) => setPicked((x) => ({ ...x, [r.sr]: v }))} /></td>
            <td className="num" data-l="PO rate">{rs(r.poRate)}</td><td className="num" data-l="Card rate">{rs(p.customer)}</td><td className="num" data-l="Vendor rate">{rs(p.vendor)}</td>
            <td data-l="Check"><PoRateCheck qty={r.qty} poRate={r.poRate} cardRate={p.customer} vendorRate={p.vendor} flag={p.flag ? flagText(p) : undefined} /></td>
          </tr>); })}
      </tbody></table>
    </section>
  );
}

/** Paper, rate, HSN code and new or repeat of every label not sent yet. A size that is not on the card gets its rate typed in. */
export function LabelRatesD({ c, po }: { c: Ctx; po: string }) {
  const its = c.snap.items.filter((i) => i.po === po && i.kind === 'label' && !i.delivered && i.stage === 'awarded');
  const known = papersByCode(c.snap.items);
  const [paper, setPaper] = useState<Record<string, string>>(Object.fromEntries(its.map((i) => [i.id, i.paper ?? known[i.code] ?? ''])));
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [start] = useState(paper);
  const [reps, setReps] = useState<Record<string, boolean>>(Object.fromEntries(its.map((i) => [i.code, i.rep])));
  // By code, not by row: one label can stand on two rows of a PO.
  const [hsns, setHsns] = useState<Record<string, string>>(Object.fromEntries(its.map((i) => [i.code, i.hsn ?? ''])));
  const hsnOf = (i: UItem) => { const v = (hsns[i.code] ?? '').trim() || null; return v === (i.hsn ?? null) ? undefined : v; };
  const rows = its.map((i) => {
    const p = priceLabel(c.snap.rateCard, { desc: i.desc, qty: i.qty, paper: paper[i.id] || null });
    // A rate already agreed stays, unless the paper is changed here.
    const agreed = i.vendorRate != null && i.vendorRate !== p.vendor && paper[i.id] === start[i.id] ? String(i.vendorRate) : '';
    const manual = typed[i.id] ?? agreed;
    const own = manual.trim() === '' ? null : Number(manual);
    return { i, p, manual, bad: own !== null && !(own > 0), badHsn: !/^(\d{4,8})?$/.test((hsns[i.code] ?? '').trim()), rate: own ?? p.vendor, rep: reps[i.code] ?? i.rep, hsn: hsnOf(i) };
  });
  const ready = rows.filter((r) => !r.bad && !r.badHsn && (r.rate != null || r.i.vendorRate == null) && (r.rep !== r.i.rep || r.hsn !== undefined || r.rate !== r.i.vendorRate || r.p.paper !== (r.i.paper ?? null) || r.p.customer !== (r.i.cardRate ?? null)));
  const save = () => {
    c.dlg(null);
    void c.run(() => c.store.setLabelRates(ready.map((r) => ({ itemId: r.i.id, paper: r.p.paper, vendorRate: r.rate, cardRate: r.p.customer, rep: r.rep, hsn: r.hsn }))), `Saved for ${ready.length} label${ready.length === 1 ? '' : 's'}.`);
  };
  return (
    <Dlg title={`Label details for ${po}`} onClose={() => c.dlg(null)} foot={<><Cancel c={c} /><button className="btn pri" disabled={!ready.length || rows.some((r) => r.bad || r.badHsn)} onClick={save}><Save size={18} aria-hidden="true" />Save {ready.length} label{ready.length === 1 ? '' : 's'}</button></>}>
      <p className="mut">The rate comes from the card by paper, size and quantity. Type a rate only when the card has none, or when you agreed a different one. Clear the box to go back to the card. An HSN code typed here is kept for that label. Empty means {getSettings().labelOrder.hsn || 'the one in Settings'}.</p>
      <table className="resp ldet"><thead><tr><th>Label</th><th>Paper</th><th>Job</th><th>Vendor rate</th><th>HSN</th></tr></thead><tbody>
        {rows.map(({ i, p, manual, bad, badHsn, rep }) => (
          <tr key={i.id}><td><b>{i.code}</b><small>{i.desc}</small><small>{i.qty.toLocaleString('en-IN')} pcs · PO rate {rs(i.poRate)}</small></td>
            <td data-l="Paper"><PaperPick card={c.snap.rateCard} label={`Paper for ${i.code}`} value={paper[i.id] || p.paper || ''} onChange={(v) => setPaper({ ...paper, [i.id]: v })} /></td>
            <td data-l="Job"><JobPick code={i.code} rep={rep} onChange={(v) => setReps({ ...reps, [i.code]: v })} /></td>
            <td data-l="Vendor rate"><input type="number" min="0" step="0.01" inputMode="decimal" aria-label={`Vendor rate for ${i.code}`} aria-invalid={bad} placeholder={p.vendor == null ? 'Type the rate' : String(p.vendor)} value={manual} onChange={(e) => setTyped({ ...typed, [i.id]: e.target.value })} /><small>{p.flag ? flagText(p) : `Card: ${rs(p.vendor)}`}</small></td>
            <td data-l="HSN"><input type="text" inputMode="numeric" maxLength={8} aria-label={`HSN code for ${i.code}`} aria-invalid={badHsn} placeholder={getSettings().labelOrder.hsn} value={hsns[i.code] ?? ''} onChange={(e) => setHsns({ ...hsns, [i.code]: e.target.value })} /></td></tr>))}
      </tbody></table>
    </Dlg>
  );
}

// ---------- order PDF ----------

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayMon = (iso: string) => `${D(iso).getUTCDate()}-${MON[D(iso).getUTCMonth()]}`;

/** The date as the PO prints it. A date the app only estimated is never printed as a promise. */
export const dueText = (i: UItem) => (i.est ? 'To confirm' : `${dayMon(i.due)}-${i.due.slice(2, 4)}`);

/** What is still missing before the order PDF may go out. */
export function orderGaps(o: LabelOrderSettings, vendor?: Vendor): string[] {
  const need: [string, string | undefined][] = [
    ['your company name', o.company.name], ['your address', o.company.address], ['your GSTIN', o.company.gstin],
    ['the delivery name', o.deliverTo.name], ['the delivery address', o.deliverTo.address],
    ...(vendor ? [['the vendor address', vendor.address], ['the vendor GSTIN', vendor.gstin]] as [string, string | undefined][] : []),
  ];
  return need.filter(([, v]) => !v?.trim()).map(([k]) => k);
}

/** The vendor's purchase order. It carries only the vendor's rate, never what the customer pays. */
export function vendorOrder(c: Ctx, po: string, its: UItem[], vendor: Vendor, notice: string): OrderPdf {
  const o = getSettings().labelOrder;
  return {
    title: 'PURCHASE ORDER', poNumber: po, date: `${dayMon(c.snap.today)} ${c.snap.today.slice(0, 4)}`, company: o.company,
    leftTitle: 'Vendor Details-', left: { name: vendor.name, address: vendor.address ?? '', gstin: vendor.gstin ?? '', contact: vendor.contact ?? '', phoneEmail: [vendor.email, vendor.phone && `+${vendor.phone}`].filter(Boolean).join('; ') },
    rightTitle: 'Delivery Details', right: o.deliverTo, notice,
    lines: its.map((i) => ({ code: i.code, desc: i.desc, hsn: i.hsn ?? o.hsn, due: dueText(i), qty: i.qty, rate: i.vendorRate ?? 0 })),
    gstPct: o.gstPct, remarks: o.remarks, terms: o.terms.split('\n').map((t) => t.trim()).filter(Boolean), supplierLabel: 'Supplier (Authorised Signatory)',
  };
}

const makePdf = async (o: OrderPdf) => (await import('@pressloop/core/src/orderPdf')).buildOrderPdf(o);

export interface VendorPo { label: string; name: string; order: () => OrderPdf }
/** New and repeat labels never share a PDF: a mixed PO becomes two, with the same PO number and their own totals. */
export function vendorPos(c: Ctx, po: string, its: UItem[], vendor: Vendor, notice: string, anyRepeat: boolean): VendorPo[] {
  const groups = [{ label: 'New', its: its.filter((i) => !i.rep) }, { label: 'Repeat', its: its.filter((i) => i.rep) }].filter((g) => g.its.length);
  const two = groups.length > 1;
  // With a repeat anywhere on the PO, the highlighted line belongs to the repeat labels only.
  return groups.map((g) => ({ label: g.label, name: `Labels-Purchase order - ${po}${two ? ` - ${g.label}` : ''}.pdf`, order: () => vendorOrder(c, po, g.its, vendor, anyRepeat && g.label === 'New' ? '' : notice) }));
}
export const attachOrders = async (list: VendorPo[]): Promise<Draft['attachments']> => Promise.all(list.map(async (p) => ({ name: p.name, bytes: await makePdf(p.order()) })));

export function PreviewPdf({ c, order, what }: { c: Ctx; order: () => OrderPdf; /** which PDF, when there are two */ what?: string }) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const make = async () => {
    setBusy(true);
    try { const b = await makePdf(order()); setUrl(URL.createObjectURL(new Blob([new Uint8Array(b)], { type: 'application/pdf' }))); }
    catch (e) { c.toast(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };
  return <div className="row" style={{ margin: '10px 0' }}><button type="button" className="btn" disabled={busy} onClick={() => void make()}><FileText size={18} aria-hidden="true" />{url ? `Make the ${what ?? ''}PDF again` : `Make the ${what ?? ''}PDF to check it`}</button>{url && <a className="plink" href={url} target="_blank" rel="noreferrer">Open the {what ?? ''}PDF</a>}</div>;
}

/** Reasons the label order cannot go out yet. */
export function orderBlocks(c: Ctx, its: UItem[], vendor?: Vendor): string[] {
  if (!vendor) return ['The label vendor is switched off. Switch it on in Settings, Vendors.'];
  const gaps = orderGaps(getSettings().labelOrder, vendor);
  const out: string[] = [];
  if (gaps.length) out.push(`Fill in ${gaps.join(', ')} in Settings first. They are printed on the PDF.`);
  if (its.some((i) => i.vendorRate == null)) out.push('Some labels have no rate yet. Set them first.');
  if (c.store.mode === 'live' && !c.snap.bridge?.attachments) out.push('The Gmail bridge in Google is an older version that cannot attach PDFs. Paste the new Code.gs and Drafts.gs, then wait five minutes.');
  return out;
}

export const Blocks = ({ list }: { list: string[] }) => (list.length ? <div className="note" role="alert"><p><TriangleAlert size={16} aria-hidden="true" /> <b>This cannot be sent yet.</b></p><ul>{list.map((b) => <li key={b}>{b}</li>)}</ul></div> : null);

/** An email that did not go out: what it holds, then send it again or put it aside. */
export function FailedD({ c, id }: { c: Ctx; id: string }) {
  const f = c.snap.failedMail.find((x) => x.id === id);
  const [to, setTo] = useState(f?.to ?? '');
  if (!f) return null;
  const act = (fn: () => Promise<void>, ok: string) => { c.dlg(null); void c.run(fn, ok); };
  return (
    <Dlg title="This email did not go out" onClose={() => c.dlg(null)} foot={<><Cancel c={c} />
      <button className="btn" onClick={() => act(() => c.store.dismissFailed(id), 'Put aside. Nothing was sent.')}><X size={18} aria-hidden="true" />Do not send</button>
      <button className="btn pri" disabled={!to.trim()} onClick={() => act(() => c.store.resendFailed(id, to.trim()), 'Queued again. It goes out within a few minutes.')}><SendIcon size={18} aria-hidden="true" />Send again</button></>}>
      <div className="note"><b>Reason:</b> {f.error}</div>
      <label htmlFor="fto">To</label><input id="fto" type="email" value={to} onChange={(e) => setTo(e.target.value)} />
      <p>{f.cc && <><b>Copy to:</b> {f.cc}<br /></>}<b>Subject:</b> {f.subject}{f.files.length > 0 && <><br /><b>Attached:</b> {f.files.join(', ')}</>}</p>
      <div className="tw" dangerouslySetInnerHTML={{ __html: f.html.replace('<table ', '<table class="mt" ') }} />
    </Dlg>
  );
}

// ---------- settings ----------

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function RateCardD({ c }: { c: Ctx }) {
  const cur = c.snap.rateCard;
  const [text, setText] = useState(cur ? cardToCsv(cur) : ''), [file, setFile] = useState('');
  const res = useMemo(() => (text ? parseCardCsv(text) : null), [text]);
  const save = () => { const card = res!.card!; c.dlg(null); void c.run(() => c.store.saveRateCard(card), `Rate card saved: ${card.rows.length} sizes. New orders use it from now on.`); };
  return (
    <Dlg title="Label rate card" onClose={() => c.dlg(null)} foot={<><Cancel c={c} /><button className="btn pri" disabled={!res?.card} onClick={save}><Save size={18} aria-hidden="true" />Save rate card</button></>}>
      <p className="mut">Use a CSV file with the columns Paper, Size, Side (vendor or customer) and one column per quantity slab. A slab holds up to its quantity, so 7,000 labels use the 10,000 rate. Excel and Google Sheets can both save one.</p>
      <label className="btn upl" htmlFor="rcf"><FileUp size={18} aria-hidden="true" />Choose a CSV file</label>
      <input id="rcf" className="sr" type="file" accept=".csv,text/csv" onChange={async (e) => { const f = e.target.files?.[0]; if (f) { setFile(f.name); setText(await f.text()); } e.target.value = ''; }} />
      {file && <span className="mut"> {file}</span>}
      <div aria-live="polite">{res && (res.card ? <p className="okmsg"><Check size={16} aria-hidden="true" /> {res.card.rows.length} sizes read, {cardPapers(res.card).join(', ')}.</p>
        : <div className="note"><b>This card cannot be used yet.</b><ul>{res.problems.slice(0, 12).map((p, n) => <li key={n}>{p}</li>)}</ul>{res.problems.length > 12 && <p>And {res.problems.length - 12} more.</p>}</div>)}</div>
    </Dlg>
  );
}

export function LabelOrderD({ c }: { c: Ctx }) {
  const cur = getSettings();
  const [o, setO] = useState(cur.labelOrder), [gst, setGst] = useState(String(cur.labelOrder.gstPct)), [only, setOnly] = useState(cur.labelsOnly), [err, setErr] = useState('');
  const field = (g: 'company' | 'deliverTo', k: string, label: string, area = false): ReactNode => {
    const id = `lo-${g}-${k}`, value = (o[g] as Record<string, string>)[k] ?? '';
    const set = (v: string) => setO({ ...o, [g]: { ...o[g], [k]: v } });
    return <div key={id}><label htmlFor={id}>{label}</label>{area ? <textarea id={id} className="short" value={value} onChange={(e) => set(e.target.value)} /> : <input id={id} type="text" value={value} onChange={(e) => set(e.target.value)} />}</div>;
  };
  const save = () => {
    const pct = Number(gst);
    if (gst.trim() === '' || !(pct >= 0 && pct <= 40)) { setErr('Enter a GST percent from 0 to 40.'); return; }
    c.dlg(null);
    void c.run(() => c.store.updateSettings!({ ...cur, labelsOnly: only, labelOrder: { ...o, gstPct: pct } }, []), 'Label order settings saved.');
  };
  return (
    <Dlg title="Label orders" onClose={() => c.dlg(null)} foot={<><Cancel c={c} /><button className="btn pri" onClick={save}><Save size={18} aria-hidden="true" />Save settings</button></>}>
      <label>Cartons</label><Choice label="Cartons" value={only ? 'hold' : 'on'} options={[{ value: 'hold', label: 'On hold, labels only' }, { value: 'on', label: 'Work on cartons too' }]} onChange={(v) => setOnly(v === 'hold')} />
      <fieldset className="slabs"><legend>Your company, as printed</legend>{field('company', 'name', 'Name')}{field('company', 'address', 'Address', true)}{field('company', 'gstin', 'GSTIN')}{field('company', 'email', 'Email')}{field('company', 'phone', 'Phone')}{field('company', 'signatory', 'Signed by')}{field('company', 'designation', 'Designation')}</fieldset>
      <fieldset className="slabs"><legend>Delivery details, as printed</legend>{field('deliverTo', 'name', 'Company name')}{field('deliverTo', 'address', 'Address', true)}{field('deliverTo', 'gstin', 'GSTIN')}{field('deliverTo', 'contact', 'Contact person')}{field('deliverTo', 'phoneEmail', 'Phone and email')}</fieldset>
      <label htmlFor="lohsn">HSN code for labels</label><input id="lohsn" type="text" value={o.hsn} onChange={(e) => setO({ ...o, hsn: e.target.value })} />
      <label htmlFor="logst">GST %</label><input id="logst" type="number" min="0" max="40" step="0.1" inputMode="decimal" value={gst} onChange={(e) => setGst(e.target.value)} />
      <label htmlFor="lorem">Remarks</label><textarea id="lorem" className="short" value={o.remarks} onChange={(e) => setO({ ...o, remarks: e.target.value })} />
      <label htmlFor="lomn">Notes in the PO email, one per line</label><textarea id="lomn" value={o.mailNotes} onChange={(e) => setO({ ...o, mailNotes: e.target.value })} />
      <label htmlFor="loter">Terms, one per line</label><textarea id="loter" value={o.terms} onChange={(e) => setO({ ...o, terms: e.target.value })} />
      {err && <p className="flag" role="alert">{err}</p>}
    </Dlg>
  );
}

export function LabelSettings({ c }: { c: Ctx }) {
  const card = c.snap.rateCard, o = getSettings().labelOrder, gaps = orderGaps(o);
  return (
    <section className="card" style={{ marginTop: 14 }}>
      <div className="setrow"><h2>Label rates</h2><button type="button" className="btn sm" onClick={() => c.dlg({ t: 'rateCard' })}><FileUp size={16} aria-hidden="true" />{card ? 'Change the card' : 'Add the card'}</button></div>
      {card ? <>
        <p>{card.rows.length} sizes on {cardPapers(card).join(', ')}. A quantity between two slabs uses the bigger slab.</p>
        <details><summary>See all rates</summary><div className="tw"><table className="sc"><thead><tr><th>Paper and size</th><th>Side</th>{card.slabs.map((s) => <th key={s} className="num">{s.toLocaleString('en-IN')}</th>)}</tr></thead>
          <tbody>{card.rows.flatMap((r) => (['vendor', 'customer'] as const).map((side) => <tr key={r.paper + r.size + side}><th scope="row">{r.paper} {r.size}</th><td>{side === 'vendor' ? 'Vendor' : c.snap.customerName}</td>{r[side].map((v, n) => <td key={n} className="num">{v ?? '-'}</td>)}</tr>))}</tbody></table></div></details>
        <button type="button" className="btn sm" onClick={() => download('label-rates.csv', cardToCsv(card))}><Download size={16} aria-hidden="true" />Download as CSV</button>
      </> : <p className="mut">No rate card yet. Until there is one, labels cannot be priced or checked.</p>}
      <div className="setrow" style={{ marginTop: 16 }}><h2>Label orders</h2><button type="button" className="btn sm" onClick={() => c.dlg({ t: 'labelOrder' })}><Pencil size={16} aria-hidden="true" />Edit<span className="sr"> label orders</span></button></div>
      <dl className="kv"><dt>Cartons</dt><dd>{getSettings().labelsOnly ? 'On hold. They stay visible, nothing is sent for them.' : 'Worked on like labels.'}</dd>
        <dt>Order PDF</dt><dd>{gaps.length ? `Still needs ${gaps.join(', ')}.` : `${o.company.name}, HSN ${o.hsn}, GST ${o.gstPct}%`}</dd></dl>
    </section>
  );
}
