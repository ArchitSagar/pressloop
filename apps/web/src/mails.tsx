import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, RotateCw, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { checkPoMail, extractPdfItems, isSender, parseItems, poDiff, poNumbersIn, poPrefixes, validateConfig, type ParsedPo, type PdfRead, type PoMailCheck } from '@pressloop/core';
import cfgRaw from '../../../config/tenants/demo.json';
import type { Ctx } from './ctx';
import { fmt } from './model';
import { getSettings } from './settings';
import { Skeleton } from './ui';
import type { InboxMail, Snapshot, Store, UItem } from './store';

const cfg = validateConfig(cfgRaw);

/** One attached PDF after reading it. */
export interface MailPdf { bytes: Uint8Array | null; po: ParsedPo | null; read: PdfRead; forUs: boolean; /** the download failed, so it is worth trying again */ failed?: boolean }
export interface MailState extends PoMailCheck { files: (MailPdf | null)[]; revised: Record<string, string[]> }

const isPoMail = (m: InboxMail) => m.kind === 'po' || m.kind === 'unknown';
const MAX_BYTES = 15 * 1024 * 1024, READ_MS = 30_000;

async function readPdf(store: Store, path: string, knownPrefixes: string[]): Promise<MailPdf> {
  let bytes: Uint8Array;
  try { bytes = await store.fetchPdf!(path); } catch (e) { console.warn('PDF not opened', path, e); return { bytes: null, po: null, read: 'unread', forUs: true, failed: true }; }
  let timer: number | undefined;
  try {
    if (bytes.length > MAX_BYTES) throw new Error('too big');
    const items = await Promise.race([extractPdfItems(bytes), new Promise<never>((_, no) => { timer = window.setTimeout(() => no(new Error('took too long')), READ_MS); })]);
    const gstin = getSettings().labelOrder.company.gstin.trim().toUpperCase();
    const forUs = !gstin || items.some((i) => i.str.toUpperCase().includes(gstin));
    let po: ParsedPo | null = null;
    try { po = parseItems(cfg.customer.parser, items); } catch (e) { console.warn('PDF is not a PO', path, e); }
    if (po?.poNumber && po.items.length) return { bytes, po, read: { po: po.poNumber }, forUs };
    // A scan has no text, and a PO in a changed layout still says that it is one. Both need a look. Anything else is another document.
    const text = items.map((i) => i.str).join(' ');
    const maybe = text.trim().length < 20 || /purchase\s*order|work\s*order/i.test(text) || poNumbersIn(text, knownPrefixes).length > 0;
    return { bytes, po: null, read: maybe ? 'unread' : 'other', forUs };
  } catch (e) { console.warn('PDF not read', path, e); return { bytes, po: null, read: 'unread', forUs: true }; }
  finally { window.clearTimeout(timer); }
}

/** What each waiting mail holds, decided by the PDFs in it. Each PDF is read once; one that could not be downloaded is tried again on every reload. */
export function useMails(snap: Snapshot | null, store: Store): Map<string, MailState> {
  const [read, setRead] = useState<Record<string, MailPdf>>({});
  const busy = useRef(new Set<string>());
  const waiting = useMemo(() => (snap?.inbox ?? []).filter(isPoMail), [snap]);
  const prefixes = useMemo(() => [...new Set([...(snap ? getSettings().customer.poPrefixes : []), ...poPrefixes(new Set(snap?.items.map((i) => i.po)))])], [snap]);
  useEffect(() => {
    if (!store.fetchPdf) return;
    for (const p of new Set(waiting.flatMap((m) => m.paths))) {
      if (busy.current.has(p) || (read[p] && !read[p]!.failed)) continue;
      busy.current.add(p);
      void readPdf(store, p, prefixes).then((x) => { busy.current.delete(p); setRead((r) => ({ ...r, [p]: x })); });
    }
  }, [waiting]); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(() => {
    const senders = snap ? getSettings().customer.senders : [];
    const orders = new Map<string, UItem[]>();
    snap?.items.forEach((i) => orders.set(i.po, [...(orders.get(i.po) ?? []), i]));
    return new Map(waiting.map((m) => {
      const files = m.paths.map((p) => read[p] ?? null);
      const revised: MailState['revised'] = {};
      for (const f of files) {
        const have = f?.po ? orders.get(f.po.poNumber) : undefined;
        if (!f?.po || !have) continue;
        const diff = poDiff(f.po.items, have.map((i) => ({ code: i.code, qty: i.orderedQty ?? null, rate: i.poRate, due: i.est ? null : i.firstDue ?? i.due })));
        if (diff.length) revised[f.po.poNumber] = diff;
      }
      const check = checkPoMail({ subject: m.subject, known: m.kind === 'po' || isSender(senders, m.from), read: files.map((f) => f && f.read), existing: orders.keys(), prefixes });
      return [m.id, { ...check, files, revised }];
    }));
  }, [waiting, read, snap, prefixes]);
}

/** The mails that need the owner, for Today and the counter. */
export function mailTodos(inbox: InboxMail[], mails: Map<string, MailState>, customer: string): { t: string; s: string }[] {
  return inbox.filter(isPoMail).flatMap((m) => {
    const x = mails.get(m.id);
    if (!x || x.state === 'reading' || x.state === 'other') return [];
    if (x.state === 'ask') return [{ t: `Is this mail from ${customer}?`, s: `${m.from} · ${m.subject}` }];
    const out: { t: string; s: string }[] = [];
    if (x.fresh.length) out.push({ t: `New ${customer} PO arrived: ${x.fresh.join(', ')}`, s: 'Read from the email PDF. Check it and create the PO.' });
    if (Object.keys(x.revised).length) out.push({ t: `Changed PO: ${Object.keys(x.revised).join(', ')}`, s: 'A mail holds a different version of a PO you already have.' });
    if (x.missing.length) out.push({ t: `PO ${x.missing.join(', ')} is named in a mail, but could not be read`, s: m.subject });
    else if (x.unread) out.push({ t: `A PDF from ${customer} could not be read`, s: m.subject || m.from });
    return out;
  });
}

/** One mail can carry several POs. It stays in the Inbox until the owner is done with all of them. */
export function MailReview({ c, mail, review }: { c: Ctx; mail: InboxMail; review: (bytes: Uint8Array, po: ParsedPo, onDone: () => Promise<void>) => ReactNode }) {
  const x = c.mails.get(mail.id);
  const who = c.snap.customerName;
  const close = () => c.store.markInboxDone(mail.id);
  const fake = mail.fake ? <div className="note" role="alert"><b><ShieldAlert size={16} aria-hidden="true" /> Gmail could not confirm that {mail.from} really sent this.</b> Check with {who} by phone before you use it.</div> : null;
  if (!x || x.state === 'reading') return <section className="card"><Skeleton label={`Reading ${mail.subject}`} lines={4} /></section>;
  if (x.state === 'ask') {
    const found = x.files.flatMap((f) => (f?.po ? [f.po.poNumber] : []));
    return (
      <section className="card"><h2>Is this mail from {who}?</h2>
        <p><b>{mail.from}</b> is a new address. {found.length ? `It sent PO ${found.join(', ')}.` : 'It names a PO number, but its PDF could not be read as a PO.'}</p><p className="mut">{mail.subject}</p>{fake}
        <div className="row">{!mail.fake && <button className="btn pri" onClick={() => void c.run(() => c.store.trustSender(mail.from), `${mail.from} is remembered. Its PO mails now come in directly.`)}><ShieldCheck size={18} aria-hidden="true" />Yes, remember this address</button>}
          <button className="btn" onClick={() => void c.run(close, 'Mail put aside. No PO was created.')}><X size={18} aria-hidden="true" />No, put it aside</button></div></section>);
  }
  if (x.state === 'other') return (
    <section className="card"><div className="setrow"><h2>{mail.subject || 'Mail without a subject'}</h2><button type="button" className="btn sm" onClick={() => void c.run(close, 'Mail put aside.')}><Check size={16} aria-hidden="true" />Done</button></div>
      <p className="mut">From {mail.from}, {fmt(new Date(mail.receivedAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }))}. There is no PO in it. It may be artwork, so open it in Gmail if you expected something.</p>{fake}</section>);
  const finished = (no: string) => !x.missing.length && !x.unread && !Object.keys(x.revised).length && x.fresh.every((n) => n === no) && x.files.filter((f) => f?.po?.poNumber === no).length === 1;
  return (
    <>
      <section className="card"><div className="setrow"><h2>{mail.subject}</h2><button type="button" className="btn sm" onClick={() => void c.run(close, 'Mail put aside.')}><Check size={16} aria-hidden="true" />Done with this mail</button></div>
        <p className="mut">From {mail.from}. {mail.paths.length} PDF{mail.paths.length === 1 ? '' : 's'} attached. It stays here until every PO is created.</p>{fake}
        {x.missing.length > 0 && <div className="note" role="alert"><b>{x.missing.join(', ')} {x.missing.length === 1 ? 'is' : 'are'} in the subject, but no attached PDF could be read as {x.missing.length === 1 ? 'that PO' : 'those POs'}.</b> Open the mail in Gmail, or add the PDF below.</div>}
        {x.unread > 0 && <div className="note" role="alert"><b>{x.unread} attached PDF{x.unread === 1 ? '' : 's'} could not be read.</b> {x.files.some((f) => f?.failed) ? <>The file did not open. <button type="button" className="link" onClick={() => void c.run(async () => {})}><RotateCw size={16} aria-hidden="true" /> Try again</button></> : 'It may be a scan or a changed layout. Open the mail in Gmail to see what it is.'}</div>}</section>
      {x.files.map((f, n) => {
        if (!f?.po || !f.bytes) return null;
        const no = f.po.poNumber, diff = x.revised[no];
        const open = <button type="button" className="link" onClick={() => c.go('po', no)}>Open PO</button>;
        if (diff) return <section className="card" key={n}><h2>PO {no} has changed</h2><div className="note"><b>This PDF differs from the PO in the app.</b><ul>{diff.map((d) => <li key={d}>{d}</li>)}</ul></div><p className="mut">Nothing was changed for you, and no second order is made. {open}</p></section>;
        if (!x.fresh.includes(no)) return <section className="card" key={n}><p><Check size={16} aria-hidden="true" /> <b>{no}</b> is in the app, with the same items. {open}</p></section>;
        return <div key={n}>{!f.forUs && <div className="note" role="alert"><b>PO {no} does not carry your GSTIN.</b> It may be addressed to another company.</div>}
          {review(f.bytes, f.po, async () => { if (finished(no)) await close(); })}</div>;
      })}
    </>
  );
}
