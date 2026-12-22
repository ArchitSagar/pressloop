import { useState, type ReactNode } from 'react';
import { awardCarton } from '@pressloop/core';
import cfgRaw from '../../../config/tenants/demo.json';
import { validateConfig } from '@pressloop/core';
import type { Ctx, DlgState } from './ctx';
import { fmt, inr, add } from './model';
import { X as XIcon, X, Plus, ChevronUp, ChevronDown, Award as AwardIcon, CalendarClock, Check, Save, Send as SendIcon, Truck, UserPlus } from 'lucide-react';
import { Choice, DatePick, Select } from './controls';
import { fill, getSettings } from './settings';
import { cleanEmail, companyDomain, normalizePhone } from '@pressloop/core';
import { Dlg, Pill, esc, mailHtml, mailTableHtml } from './ui';
import { REASONS, type Draft, type Kind, type PoMail, type UItem } from './store';
import { OutboxD, TrackerD } from './outbox';
import { attachOrders, Blocks, dueText, FailedD, jobText, REPEAT_LINE, LabelOrderD, LabelRatesD, orderBlocks, PreviewPdf, RateCardD, rateGaps, vendorPos } from './labels';

const cfg = validateConfig(cfgRaw);
const SIGN = 'Thanks,\nArjun Print and Pack';
const Cancel = ({ c }: { c: Ctx }) => <button className="btn" onClick={() => c.dlg(null)}><XIcon size={18} aria-hidden="true" />Cancel</button>;
const REASON_OPTS = [{ value: '', label: 'No reason' }, ...REASONS.map((x) => ({ value: x, label: x }))];

function MailBlock({ k, head, to, setTo, subj, setSubj, intro, setIntro, cols, rows, outro }: {
  k: number; head?: ReactNode; to: string; setTo(v: string): void; subj: string; setSubj(v: string): void; intro: string; setIntro(v: string): void;
  cols: string[]; rows: (string | number)[][]; outro: string;
}) {
  return (
    <div className="mail">{head}
      <label htmlFor={`mt${k}`}>To</label><input id={`mt${k}`} type="email" value={to} onChange={(e) => setTo(e.target.value)} />
      <label htmlFor={`ms${k}`}>Subject</label><input id={`ms${k}`} type="text" value={subj} onChange={(e) => setSubj(e.target.value)} />
      <label htmlFor={`mi${k}`}>Message</label><textarea id={`mi${k}`} className="short" value={intro} onChange={(e) => setIntro(e.target.value)} />
      <div className="tw" dangerouslySetInnerHTML={{ __html: mailTableHtml(cols, rows).replace('<table ', '<table class="mt" ') }} />
      <p className="outro" dangerouslySetInnerHTML={{ __html: esc(outro).replace(/\n/g, '<br>') }} />
    </div>
  );
}

/** Editable draft state for one email. */
function useDraft(to: string, subj: string, intro: string) {
  const [t, setT] = useState(to), [s, setS] = useState(subj), [i, setI] = useState(intro);
  return { t, setT, s, setS, i, setI };
}

/** One mail to the customer per PO mail it is about, each as an answer to that mail. POs without a known mail share one new mail. */
function customerMails(c: Ctx, its: UItem[]) {
  const groups = new Map<string, { mail: PoMail | null; its: UItem[] }>();
  its.forEach((i) => { const mail = c.snap.poMail[i.po] ?? null, k = mail?.messageId ?? ''; groups.set(k, { mail, its: [...(groups.get(k)?.its ?? []), i] }); });
  return [...groups.values()];
}

function CustomerMail({ k, mail, subject, intro: first, cols, rows, outro, onDraft }: { k: number; mail: PoMail | null; subject: string; intro: string; cols: string[]; rows: (string | number)[][]; outro: string; onDraft(d: Draft): void }) {
  const [cc, setCc] = useState(mail?.cc ?? '');
  const f = useDraft(mail?.from ?? getSettings().customer.email, mail ? `Re: ${mail.subject.replace(/^(re:\s*)+/i, '')}` : subject, first);
  onDraft({ vendorKey: 'biodeal', to: f.t, cc: cc.trim(), subject: f.s, html: mailHtml(f.i, cols, rows, outro), ...(mail ? { replyTo: mail.messageId } : {}) });
  return (
    <div className="mail">
      {mail && <p className="mut sm">Goes out as an answer in the mail thread this PO came in.</p>}
      <label htmlFor={`cmt${k}`}>To</label><input id={`cmt${k}`} type="email" value={f.t} onChange={(e) => f.setT(e.target.value)} />
      <label htmlFor={`cmc${k}`}>Copy to</label><input id={`cmc${k}`} type="text" value={cc} onChange={(e) => setCc(e.target.value)} />
      {mail ? <p className="mut sm">Subject: {f.s}</p> : <><label htmlFor={`cms${k}`}>Subject</label><input id={`cms${k}`} type="text" value={f.s} onChange={(e) => f.setS(e.target.value)} /></>}
      <label htmlFor={`cmi${k}`}>Message</label><textarea id={`cmi${k}`} className="short" value={f.i} onChange={(e) => f.setI(e.target.value)} />
      <div className="tw" dangerouslySetInnerHTML={{ __html: mailTableHtml(cols, rows).replace('<table ', '<table class="mt" ') }} />
      <p className="outro" dangerouslySetInnerHTML={{ __html: esc(outro).replace(/\n/g, '<br>') }} />
    </div>
  );
}

/** Every address must be real before anything is queued. Returns what is wrong, or ''. */
const badAddress = (ds: Draft[]) => {
  for (const d of ds) for (const x of [d.to, ...(d.cc ?? '').split(',').filter((y) => y.trim())]) if (!cleanEmail(x)) return x.trim() ? `"${x.trim()}" is not an email address.` : 'Enter the address to send to.';
  return '';
};

/** Missing artwork, asked from the people who sent the PO. */
function RemindCustomer({ c, its }: { c: Ctx; its: UItem[] }) {
  const { m } = c, name = c.snap.customerName;
  const [groups] = useState(() => customerMails(c, its)), [err, setErr] = useState('');
  const drafts: Draft[] = [];
  const cols = ['PO', 'Item Code', 'RM/PM Material', 'Order Qty', 'Due', 'Status'];
  const go = () => {
    const bad = badAddress(drafts);
    if (bad) { setErr(bad); return; }
    c.dlg(null);
    void c.run(() => c.store.remindCustomer(name, groups.map((g, n) => ({ ids: g.its.map((i) => i.id), draft: drafts[n]! }))), `Reminder to ${name} queued. It now shows under Waiting for replies.`);
  };
  return (
    <Dlg title={`Reminder to ${name}`} onClose={() => c.dlg(null)} foot={<><Cancel c={c} />{groups.length > 0 && <button className="btn pri" onClick={go}><SendIcon size={18} aria-hidden="true" />{groups.length > 1 ? `Send ${groups.length} mails` : 'Send from Gmail'}</button>}</>}>
      {!groups.length && <p className="mut emptyline"><Check size={18} aria-hidden="true" />Nothing is late for {name}, so there is nothing to chase.</p>}
      {groups.map((g, n) => <CustomerMail key={g.mail?.messageId ?? 'new'} k={n} mail={g.mail} subject={`${getSettings().customer.artworkSubject} · ${g.its.length} item${g.its.length === 1 ? '' : 's'}`}
        intro={`Hello ${name} team,\n\nPlease share the pending artwork for these items so we can keep to the delivery date:`} cols={cols}
        rows={g.its.map((i) => [i.po, i.code, i.desc, i.qty, fmt(i.due), m.days(i.due) > 0 ? `${m.days(i.due)} days late` : ''])} outro={`Please reply in this email with the date.\n\n${SIGN}`} onDraft={(d) => { drafts[n] = d; }} />)}
      {err && <p className="flag" role="alert">{err}</p>}
      {groups.length > 0 && <p className="mut">{c.store.mode === 'demo' ? 'Demo: nothing is actually sent.' : 'It goes out from your Gmail within a few minutes of pressing Send.'}</p>}
    </Dlg>
  );
}

/** Labels whose PO rate differs from the customer's card. The vendor's rate is never shown here. */
function RateMailD({ c, po }: { c: Ctx; po: string }) {
  const [its] = useState(() => rateGaps(c.snap.items.filter((i) => i.po === po))), [err, setErr] = useState('');
  const name = c.snap.customerName, drafts: Draft[] = [];
  const go = () => {
    const bad = badAddress(drafts);
    if (bad) { setErr(bad); return; }
    c.dlg(null);
    void c.run(() => c.store.writeCustomer(po, drafts[0]!), `Mail to ${name} queued.`);
  };
  return (
    <Dlg title={`Write to ${name} about ${po}`} onClose={() => c.dlg(null)} foot={<><Cancel c={c} /><button className="btn pri" onClick={go}><SendIcon size={18} aria-hidden="true" />Send from Gmail</button></>}>
      <CustomerMail k={0} mail={c.snap.poMail[po] ?? null} subject={`Rates on PO ${po}`} intro={`Hello ${name} team,\n\nThe rates of these items on PO ${po} differ from our rate card. Please check and confirm:`}
        cols={['Item Code', 'RM/PM Material', 'Order Qty', 'PO rate', 'Rate card']} rows={its.map((i) => [i.code, i.desc, i.orderedQty ?? i.qty, i.poRate, i.cardRate!])} outro={SIGN} onDraft={(d) => { drafts[0] = d; }} />
      {err && <p className="flag" role="alert">{err}</p>}
      <p className="mut">{c.store.mode === 'demo' ? 'Demo: nothing is actually sent.' : 'It goes out from your Gmail within a few minutes of pressing Send.'}</p>
    </Dlg>
  );
}

function Remind({ c, d }: { c: Ctx; d: Extract<DlgState, { t: 'remind' }> }) {
  const { m, snap } = c;
  const bio = d.who === 'biodeal';
  const ids: string[] = [];
  m.pos.forEach((p) => p.jobs.forEach((j) => j.open.forEach((i) => {
    if (i.delivered || i.hold) return;
    if (bio) { if (j.who === 'biodeal' && p.st === 'late') ids.push(i.id); }
    else if (i.vendor === d.who && m.days(i.due) > getSettings().reminders.graceDays && (!d.po || i.po === d.po)) ids.push(i.id);
  })));
  if (!ids.length && !bio && d.po) snap.items.filter((i) => i.po === d.po && i.vendor === d.who && !i.delivered).forEach((i) => ids.push(i.id));
  const its = ids.map((id) => m.byId.get(id)!);
  const name = m.vname(d.who);
  const email = snap.vendors.find((v) => v.key === d.who)?.email ?? '';
  const f = useDraft(email, getSettings().reminders.vendorSubject + ` · ${its.length} item${its.length === 1 ? '' : 's'}`,
    `Hello ${name},\n\nPlease confirm a firm delivery date for these items. They are past their due date:`);
  const cols = ['PO', 'Item Code', 'RM/PM Material', 'Order Qty', 'Due', 'Status'];
  const rows = its.map((i) => [i.po, i.code, i.desc, i.qty, fmt(i.due), m.days(i.due) > 0 ? `${m.days(i.due)} days late` : '']);
  const outro = `Please reply in this email with the date.\n\n${SIGN}`;
  if (bio) return <RemindCustomer c={c} its={its} />;
  const go = (send: boolean) => {
    const draft: Draft = { vendorKey: d.who, to: f.t, subject: f.s, html: mailHtml(f.i, cols, rows, outro) };
    c.dlg(null);
    void c.run(() => c.store.sendReminder(name, ids, draft, send), send ? `Reminder to ${name} queued. It now shows under Waiting for replies.` : 'Saved as a draft.');
  };
  return (
    <Dlg title={`Reminder to ${name}`} onClose={() => c.dlg(null)} foot={<><Cancel c={c} />{its.length > 0 && <button className="btn" disabled={!f.t} onClick={() => go(false)}><Save size={18} aria-hidden="true" />Save as Gmail draft</button>}{its.length > 0 && <button className="btn pri" disabled={!f.t} onClick={() => go(true)}><SendIcon size={18} aria-hidden="true" />Send from Gmail</button>}</>}>
      {its.length ? <MailBlock k={0} to={f.t} setTo={f.setT} subj={f.s} setSubj={f.setS} intro={f.i} setIntro={f.setI} cols={cols} rows={rows} outro={outro} /> : <p className="mut emptyline"><Check size={18} aria-hidden="true" />Nothing is late for {name}, so there is nothing to chase.</p>}
      {its.length > 0 && <p className="mut">{c.store.mode === 'demo' ? 'Demo: nothing is actually sent.' : 'It goes out from your Gmail within a few minutes of pressing Send.'}</p>}
    </Dlg>
  );
}

function DateD({ c, d }: { c: Ctx; d: Extract<DlgState, { t: 'date' }> }) {
  const i = c.m.byId.get(d.id)!;
  const [nd, setNd] = useState(i.due), [r, setR] = useState(''), [n, setN] = useState('');
  return (
    <Dlg title={`Change due date for ${i.code}`} onClose={() => c.dlg(null)} foot={<><Cancel c={c} /><button className="btn pri" disabled={!nd || nd === i.due} title={nd === i.due ? 'Pick a different date first' : undefined} onClick={() => { c.dlg(null); if (nd && nd !== i.due) void c.run(() => c.store.setDue(i.id, nd, [r, n].filter(Boolean).join(': ')), `${i.code} now due ${fmt(nd)}.`); }}><CalendarClock size={18} aria-hidden="true" />Save date</button></>}>
      <p className="mut">PO {i.po} · now {fmt(i.due)}</p>
      <label htmlFor="nd">New date</label><DatePick id="nd" autoFocus value={nd} onChange={setNd} base={i.due} />
      <label id="nrl">Reason (optional)</label><Choice label="Reason" value={r} options={REASON_OPTS} onChange={setR} />
      <label htmlFor="nn">Note (optional)</label><input id="nn" type="text" value={n} onChange={(e) => setN(e.target.value)} />
    </Dlg>
  );
}

function Reply({ c, d }: { c: Ctx; d: Extract<DlgState, { t: 'reply' }> }) {
  const [nd, setNd] = useState(add(c.snap.today, 5)), [r, setR] = useState('');
  return (
    <Dlg title={`Log reply from ${d.w.who}`} onClose={() => c.dlg(null)} foot={<><Cancel c={c} /><button className="btn pri" disabled={!nd} onClick={() => { c.dlg(null); void c.run(() => c.store.logReply(d.w, nd, r), `${d.w.who}'s reply saved. Due dates updated.`); }}><Save size={18} aria-hidden="true" />Save reply</button></>}>
      <p className="mut">{d.w.ids.length} item{d.w.ids.length === 1 ? '' : 's'} were chased {d.w.at}.</p>
      <label htmlFor="rd">New delivery date they gave</label><DatePick id="rd" value={nd} onChange={setNd} base={c.snap.today} />
      <label>Reason (optional)</label><Choice label="Reason" value={r} options={REASON_OPTS} onChange={setR} />
    </Dlg>
  );
}

function QuoteMail({ po, k, v, its, skip, toggleItem, on, setOn, onDraft }: {
  po: string; k: number; v: { key: string; name: string; email: string }; its: UItem[]; skip: Record<string, boolean>; toggleItem(id: string): void;
  on: boolean; setOn(b: boolean): void; onDraft(x: Draft): void;
}) {
  const f = useDraft(v.email, fill(getSettings().email.quoteSubject, { po, vendor: v.name }), `Hello ${v.name},\n\nPlease share the quotation.`);
  const chosen = its.filter((i) => !skip[`${v.key}|${i.id}`]);
  const cols = ['Item Code', 'RM/PM Material', 'ORDER QTY'];
  const rows = chosen.map((i) => [i.code, i.desc, i.qty]);
  const outro = `Please reply with the rate for each item.\n\n${SIGN}`;
  onDraft({ vendorKey: v.key, to: f.t, subject: f.s, html: mailHtml(f.i, cols, rows, outro) });
  const head = (
    <div className="qhead">
      <button type="button" role="switch" aria-checked={on} className={`sw ${on ? 'on' : ''}`} onClick={() => setOn(!on)} aria-label={`Send a quote request to ${v.name}`}><span /></button>
      <div className="grow"><b>{v.name}</b><small>{on ? `${chosen.length} of ${its.length} items${its.some((i) => i.rep) ? ' · includes a repeat item for their usual vendor' : ''}` : 'Skipped. No email will go to this vendor.'}</small></div>
    </div>
  );
  return (
    <div className={`qv ${on ? '' : 'off'}`}>
      {head}
      {on && (
        <>
          <div className="chips" role="group" aria-label={`Items to ask ${v.name}`}>
            {its.map((i) => {
              const sel = !skip[`${v.key}|${i.id}`];
              return <button key={i.id} type="button" className="chip" aria-pressed={sel} onClick={() => toggleItem(`${v.key}|${i.id}`)}><span className="ck" aria-hidden="true">{sel && <Check size={14} />}</span>{i.code}{i.rep ? ' (repeat)' : ''}</button>;
            })}
          </div>
          {chosen.length === 0 ? <p className="mut emptyline">Pick at least one item, or switch this vendor off.</p>
            : <MailBlock k={k} to={f.t} setTo={f.setT} subj={f.s} setSubj={f.setS} intro={f.i} setIntro={f.setI} cols={cols} rows={rows} outro={outro} />}
        </>
      )}
    </div>
  );
}

function Quote({ c, d }: { c: Ctx; d: Extract<DlgState, { t: 'quote' }> }) {
  const its = c.snap.items.filter((i) => i.po === d.po && i.kind === 'box' && !i.delivered);
  const vs = c.snap.vendors.filter((v) => v.kind === 'box');
  const [on, setOn] = useState<Record<string, boolean>>(Object.fromEntries(vs.map((v) => [v.key, true])));
  const [skip, setSkip] = useState<Record<string, boolean>>({});
  const drafts: Record<string, Draft> = {};
  const forVendor = (v: { key: string }) => its.filter((i) => !i.rep || i.usual === v.key);
  const live = vs.filter((v) => on[v.key] && forVendor(v).some((i) => !skip[`${v.key}|${i.id}`]));
  const n = live.length;
  const asDrafts = getSettings().email.gmailDrafts;
  return (
    <Dlg title={`Review ${vs.length} quote emails`} onClose={() => c.dlg(null)} foot={<><Cancel c={c} /><button className="btn pri" disabled={!n} onClick={() => {
      const ids = new Set<string>();
      live.forEach((v) => forVendor(v).filter((i) => !skip[`${v.key}|${i.id}`] && !i.rep).forEach((i) => ids.add(i.id)));
      c.dlg(null);
      const list = live.map((v) => drafts[v.key]!);
      if (asDrafts) void c.run(() => c.store.queueGmailDrafts(d.po, [...ids], list), `${n} Gmail draft${n > 1 ? 's' : ''} being made. Check them under "Emails in your Gmail drafts" on Today, then send.`);
      else void c.run(() => c.store.sendQuoteRequests(d.po, [...ids], list), `${n} quote email${n > 1 ? 's' : ''} queued. Waiting for rates.`);
    }}><SendIcon size={18} aria-hidden="true" />{!n ? 'Pick a vendor' : asDrafts ? `Create ${n} Gmail draft${n > 1 ? 's' : ''}` : `Send ${n} email${n > 1 ? 's' : ''}`}{c.store.mode === 'demo' ? ' (demo)' : ''}</button></>}>
      <p className="mut">No rates and no Biodeal name. Repeat items go only to their usual vendor, new items to all vendors. Switch a vendor off, or untick single items, to leave them out.{asDrafts ? ' The emails are made as real Gmail drafts. Nothing is sent until you send each one.' : ''}</p>
      {vs.map((v, k) => (
        <QuoteMail key={v.key} po={d.po} k={k} v={v} its={forVendor(v)} skip={skip} toggleItem={(key) => setSkip((p) => ({ ...p, [key]: !p[key] }))}
          on={!!on[v.key]} setOn={(b) => setOn({ ...on, [v.key]: b })} onDraft={(x) => { drafts[v.key] = x; }} />
      ))}
    </Dlg>
  );
}

const median = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]! : null);

function Award({ c, d }: { c: Ctx; d: Extract<DlgState, { t: 'award' }> }) {
  const { m, snap } = c;
  const its = snap.items.filter((i) => i.po === d.po && i.kind === 'box' && !i.delivered);
  const vs = snap.vendors.filter((v) => v.kind === 'box');
  const load: Record<string, { openItems: number; delayDays: number }> = {};
  vs.forEach((v) => {
    const o = snap.items.filter((i) => i.vendor === v.key && !i.delivered && i.po !== d.po);
    const l = o.filter((i) => !i.hold && m.days(i.due) > 0);
    load[v.key] = { openItems: o.length, delayDays: l.length ? l.reduce((a, i) => a + m.days(i.due), 0) / l.length : 0 };
  });
  const valid = (i: UItem, v: string) => {
    const q = i.quotes.find((x) => x.vendor === v)?.rate;
    if (!q) return null;
    const others = i.quotes.filter((x) => x.vendor !== v && x.rate).map((x) => x.rate!);
    const med = median(others);
    return q > i.poRate * 3 || (med != null && q > 5 * med) ? null : q;
  };
  const pick: Record<string, [string, string]> = {};
  const cnt = Object.fromEntries(Object.entries(load).map(([k, v]) => [k, v.openItems]));
  its.forEach((i) => {
    if (i.rep && i.usual) { pick[i.id] = [i.usual, 'usual vendor']; cnt[i.usual] = (cnt[i.usual] ?? 0) + 1; return; }
    const qs = vs.flatMap((v) => { const r = valid(i, v.key); return r ? [{ vendorKey: v.key, rate: r }] : []; });
    const live = Object.fromEntries(Object.entries(load).map(([k, v]) => [k, { openItems: cnt[k] ?? 0, delayDays: v.delayDays }]));
    const a = awardCarton(qs, live, cfg);
    if (!a.winner) { pick[i.id] = [vs[0]!.key, a.decidedBy === 'manual-needed' ? 'tie, you pick' : 'no valid rate']; return; }
    cnt[a.winner] = (cnt[a.winner] ?? 0) + 1;
    pick[i.id] = [a.winner, a.decidedBy === 'lowest-rate' || a.decidedBy === 'only-quote' ? 'lowest rate' : a.decidedBy === 'fewest-open-items' ? 'tie, fewer items' : 'tie, less delay'];
  });
  const [sel, setSel] = useState<Record<string, string>>(Object.fromEntries(its.map((i) => [i.id, pick[i.id]![0]])));
  const rateOf = (i: UItem, v: string) => valid(i, v) ?? (i.vendor === v ? i.vendorRate : null);
  const margin = its.reduce((a, i) => { const r = rateOf(i, sel[i.id]!); return r == null ? a : a + (i.poRate - r) * i.qty; }, 0);
  const go = () => {
    c.dlg(null);
    void c.run(() => c.store.award(its.map((i) => ({ itemId: i.id, vendor: sel[i.id]!, rate: rateOf(i, sel[i.id]!), decidedBy: sel[i.id] !== pick[i.id]![0] ? 'manual' : i.rep ? 'usual-vendor' : pick[i.id]![1] === 'lowest rate' ? 'lowest-rate' : pick[i.id]![1] === 'tie, fewer items' ? 'fewest-open-items' : pick[i.id]![1] === 'tie, less delay' ? 'least-delay' : 'manual' }))), 'Jobs awarded. Usual vendors updated for these items.');
  };
  return (
    <Dlg title="Choose a vendor for each item" onClose={() => c.dlg(null)} foot={<><Cancel c={c} /><button className="btn pri" onClick={go}><AwardIcon size={18} aria-hidden="true" />Award jobs</button></>}>
      <table className="resp"><thead><tr><th>Item</th><th>Rates</th><th>Vendor</th></tr></thead><tbody>
        {its.map((i) => (
          <tr key={i.id}>
            <td><b>{i.code}</b> <span className={`pill ${i.rep ? 'p-rep' : 'p-new'}`}>{i.rep ? 'Repeat' : 'New'}</span><small>{i.qty.toLocaleString('en-IN')} pcs</small><small>Picked: {pick[i.id]![1]}</small></td>
            <td data-l="Rates">{vs.map((v) => { const q = i.quotes.find((x) => x.vendor === v.key)?.rate; const ok = valid(i, v.key); return <div key={v.key}>{v.name}: {q ? '₹' + q : '-'}{q && !ok ? ' (check)' : ''}</div>; })}</td>
            <td data-l="Vendor"><Select label={`Vendor for ${i.code}`} value={sel[i.id]!} options={vs.map((v) => ({ value: v.key, label: v.name }))} onChange={(x) => setSel({ ...sel, [i.id]: x })} /></td>
          </tr>))}
      </tbody></table>
      <p className="note">Estimated margin on these items: {inr(margin)}</p>
      <p className="mut">New items go to the lowest rate. A tie goes to the vendor with fewer open items, then to the one with less delay. Repeat items stay with their usual vendor for colour consistency.</p>
    </Dlg>
  );
}

const noteList = (t: string) => { const l = t.split('\n').map((x) => x.trim()).filter(Boolean); return l.length ? `Note:\n${l.map((x, n) => `${n + 1}. ${x}`).join('\n')}` : ''; };

function SendMail({ c, k, vname, its, kind, onDraft, email }: { c: Ctx; k: number; vname: string; its: UItem[]; kind: Kind; onDraft(x: Draft): void; email: string; vkey: string }) {
  const f = useDraft(email, fill(getSettings().email.poSubject, { po: its[0]?.po ?? '', vendor: vname }), kind === 'label' ? [`Dear ${vname},`, 'Kindly find the enclosed work order and confirm the dispatch schedule.', jobText(its), noteList(getSettings().labelOrder.mailNotes)].filter(Boolean).join('\n\n') : `Hello ${vname},\n\nPlease find our purchase order. Kindly confirm the delivery date.`);
  const cols = ['Item Code', 'RM/PM Material', ...(kind === 'label' ? ['Job'] : []), 'ORDER QTY', 'Rate (₹)', 'Delivery'];
  const rows = its.map((i) => [i.code, i.desc, ...(kind === 'label' ? [i.rep ? 'Repeat' : 'New'] : []), i.qty, i.vendorRate != null ? String(i.vendorRate) : '-', kind === 'label' ? dueText(i) : fmt(i.due)]);
  const outro = `Please confirm the delivery dates.\n\n${SIGN}`;
  onDraft({ vendorKey: its[0]?.vendor ?? '', to: f.t, subject: f.s, html: mailHtml(f.i, cols, rows, outro) });
  void c;
  return <MailBlock k={k} head={<b>{vname} · {its.length} items</b>} to={f.t} setTo={f.setT} subj={f.s} setSubj={f.setS} intro={f.i} setIntro={f.setI} cols={cols} rows={rows} outro={outro} />;
}

/** The text and the PDFs depend on which labels are repeats. When that changes behind the open dialog, it starts again. */
function Send(p: { c: Ctx; d: Extract<DlgState, { t: 'send' }> }) {
  return <SendForm key={p.c.snap.items.filter((i) => i.po === p.d.po && i.kind === 'label').map((i) => `${i.id}${i.rep ? 'r' : 'n'}`).join()} {...p} />;
}

function SendForm({ c, d }: { c: Ctx; d: Extract<DlgState, { t: 'send' }> }) {
  const its = c.snap.items.filter((i) => i.po === d.po && i.kind === d.kind && !i.delivered && i.stage === 'awarded');
  const keys = [...new Set(its.map((i) => i.vendor).filter(Boolean))] as string[];
  const drafts: Record<string, Draft> = {};
  const label = d.kind === 'label';
  const vendorOf = (k: string) => c.snap.vendors.find((v) => v.key === k);
  const mine = (k: string) => its.filter((i) => i.vendor === k);
  const [notice, setNotice] = useState(label && its.some((i) => i.rep) ? REPEAT_LINE : '');
  const blocks = label ? [...new Set(keys.flatMap((k) => orderBlocks(c, mine(k), vendorOf(k))))] : [];
  const past = label ? its.filter((i) => !i.est && i.due < c.snap.today) : [];
  const send = () => {
    if (keys.some((k) => !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(drafts[k]!.to.trim()))) { c.toast('Enter one full email address for the vendor first.'); return; }
    c.dlg(null);
    void c.run(async () => {
      const list = await Promise.all(keys.map(async (k) => (label ? { ...drafts[k]!, attachments: await attachOrders(vendorPos(c, d.po, mine(k), vendorOf(k)!, notice, its.some((i) => i.rep))) } : drafts[k]!)));
      await c.store.sendPo(d.po, d.kind, its.map((i) => i.id), list);
    }, 'PO queued. The vendor clock starts today.');
  };
  return (
    <Dlg title={d.kind === 'box' ? 'Review PO emails' : 'Review PO email to the label vendor'} onClose={() => c.dlg(null)} foot={<><Cancel c={c} /><button className="btn pri" disabled={!keys.length || blocks.length > 0} onClick={send}><SendIcon size={18} aria-hidden="true" />{`Send ${keys.length} email${keys.length > 1 ? 's' : ''}${c.store.mode === 'demo' ? ' (demo)' : ''}`}</button></>}>
      <Blocks list={blocks} />
      {past.length > 0 && <div className="note"><b>{past.length} delivery date{past.length === 1 ? ' is' : 's are'} already past:</b> {past.map((i) => `${i.code} (${fmt(i.due)})`).join(', ')}. Change them on the PO page if the vendor should get a new date.</div>}
      {label && its.some((i) => !i.rep) && <div className="note"><b>{its.filter((i) => !i.rep).length} of {its.length} labels {its.filter((i) => !i.rep).length === 1 ? 'is' : 'are'} new.</b> Check that the vendor has the CDR files. {its.some((i) => i.rep) ? 'The vendor gets two PDFs in one email, one for the new labels and one for the repeats. ' : ''}If a label was printed before, change it to repeat under Change label details.</div>}
      {label && <><label htmlFor="pono">Highlighted line on the {its.some((i) => i.rep) && its.some((i) => !i.rep) ? 'repeat ' : ''}PDF (optional)</label><input id="pono" type="text" value={notice} onChange={(e) => setNotice(e.target.value)} />
        {blocks.length === 0 && keys.flatMap((k) => vendorPos(c, d.po, mine(k), vendorOf(k)!, notice, its.some((i) => i.rep)).map((p, _, all) => <PreviewPdf key={k + p.label} c={c} order={p.order} what={all.length > 1 ? `${p.label.toLowerCase()} labels ` : undefined} />))}</>}
      {keys.map((k, n) => <SendMail key={k} c={c} k={n} vkey={k} vname={c.m.vname(k)} its={mine(k)} kind={d.kind} email={c.snap.vendors.find((v) => v.key === k)?.email ?? ''} onDraft={(x) => { drafts[k] = x; }} />)}
      <p className="mut">{c.store.mode === 'demo' ? 'Demo: nothing is actually sent.' : 'The vendor gets the PO from your Gmail within a few minutes.'}</p>
    </Dlg>
  );
}

function Deliver({ c, d }: { c: Ctx; d: Extract<DlgState, { t: 'deliver' }> }) {
  const its = c.snap.items.filter((i) => i.po === d.po && i.kind === d.kind && !i.delivered);
  const [n, setN] = useState<Record<string, number>>({});
  return (
    <Dlg title="Record delivery" onClose={() => c.dlg(null)} foot={<><Cancel c={c} /><button className="btn pri" onClick={() => { c.dlg(null); void c.run(() => c.store.recordDelivery(its.map((i) => ({ itemId: i.id, arrived: n[i.id] ?? 0 }))), 'Delivery saved.'); }} disabled={!its.some((i) => (n[i.id] ?? 0) > 0)}><Truck size={18} aria-hidden="true" />Save delivery</button></>}>
      <p className="mut">Enter how many pieces arrived. Less than ordered keeps the item open.</p>
      <table className="resp"><thead><tr><th>Item</th><th>Ordered</th><th>Arrived</th></tr></thead><tbody>
        {its.map((i) => <tr key={i.id}><td><b>{i.code}</b></td><td data-l="Ordered">{i.qty.toLocaleString('en-IN')}</td><td data-l="Arrived"><input type="number" min={0} value={n[i.id] ?? 0} aria-label={`Pieces arrived for ${i.code}`} onChange={(e) => setN({ ...n, [i.id]: +e.target.value || 0 })} /></td></tr>)}
      </tbody></table>
    </Dlg>
  );
}

function VendorD({ c }: { c: Ctx }) {
  const [name, setName] = useState(''), [email, setEmail] = useState(''), [kind, setKind] = useState<Kind>('box'), [err, setErr] = useState(false);
  return (
    <Dlg title="Add a vendor" onClose={() => c.dlg(null)} foot={<><Cancel c={c} /><button className="btn pri" onClick={() => { if (!name.trim()) { setErr(true); return; } c.dlg(null); void c.run(() => c.store.addVendor(name.trim(), email, kind), `${name} added.`); }}><UserPlus size={18} aria-hidden="true" />Add vendor</button></>}>
      <label htmlFor="vn">Name</label><input id="vn" type="text" value={name} aria-invalid={err} onChange={(e) => setName(e.target.value)} />
      {err && <p className="flag" role="alert">Enter the vendor name.</p>}
      <label htmlFor="ve">Email</label><input id="ve" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      <label>Makes</label><Choice label="Makes" value={kind} options={[{ value: 'box', label: 'Cartons' }, { value: 'label', label: 'Labels' }]} onChange={(x) => setKind(x as Kind)} />
    </Dlg>
  );
}

function VendorEditD({ c, vkey }: { c: Ctx; vkey: string }) {
  const v = (c.snap.allVendors ?? c.snap.vendors).find((x) => x.key === vkey)!;
  const [name, setName] = useState(v.name), [email, setEmail] = useState(v.email), [phone, setPhone] = useState(v.phone ?? ''), [address, setAddress] = useState(v.address ?? ''), [gstin, setGstin] = useState(v.gstin ?? ''), [contact, setContact] = useState(v.contact ?? ''), [active, setActive] = useState(v.active !== false);
  const [slabs, setSlabs] = useState<{ upToQty: string; rate: string }[]>((v.slabs ?? []).map((s) => ({ upToQty: String(s.upToQty), rate: String(s.rate) })));
  const [err, setErr] = useState('');
  const save = () => {
    if (!name.trim()) { setErr('Enter the vendor name.'); return; }
    if (email.trim() && !cleanEmail(email)) { setErr('Enter a valid email address, or leave it empty.'); return; }
    if (phone.trim() && !normalizePhone(phone)) { setErr('Enter the phone number with country code, for example 91 98765 43210, or leave it empty.'); return; }
    const parsed = slabs.filter((s) => s.upToQty || s.rate).map((s) => ({ upToQty: Number(s.upToQty), rate: Number(s.rate) }));
    if (parsed.some((s) => !(s.upToQty > 0) || !(s.rate > 0))) { setErr('Each slab needs a quantity and a rate above zero.'); return; }
    if (parsed.some((s, n) => n > 0 && s.upToQty <= parsed[n - 1]!.upToQty)) { setErr('Slab quantities must go up from one row to the next.'); return; }
    c.dlg(null);
    void c.run(() => c.store.updateVendor!(vkey, { name: name.trim(), email: cleanEmail(email) ?? '', phone: phone.trim(), active, slabs: v.kind === 'label' ? parsed : undefined, address: address.trim(), gstin: gstin.trim(), contact: contact.trim() }), `${name.trim()} saved.`);
  };
  return (
    <Dlg title={`Edit ${v.name}`} onClose={() => c.dlg(null)} foot={<><Cancel c={c} /><button className="btn pri" onClick={save}><Save size={18} aria-hidden="true" />Save vendor</button></>}>
      <label htmlFor="ven">Name</label><input id="ven" type="text" value={name} onChange={(e) => setName(e.target.value)} />
      <label htmlFor="vee">Email</label><input id="vee" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      <label htmlFor="vad">Address, as printed on the PO</label><textarea id="vad" className="short" value={address} onChange={(e) => setAddress(e.target.value)} />
      <label htmlFor="vgs">GSTIN</label><input id="vgs" type="text" value={gstin} onChange={(e) => setGstin(e.target.value)} />
      <label htmlFor="vco">Contact person</label><input id="vco" type="text" value={contact} onChange={(e) => setContact(e.target.value)} />
      <label htmlFor="vph">WhatsApp number (optional)</label><input id="vph" type="tel" inputMode="tel" autoComplete="off" placeholder="91 98765 43210" value={phone} onChange={(e) => setPhone(e.target.value)} />
      <p className="mut sm">With country code. Used only to open a WhatsApp chat when you send a tracker. Keep it empty if the vendor has not agreed to get messages.</p>
      <label>Status</label><Choice label="Status" value={active ? 'on' : 'off'} options={[{ value: 'on', label: 'Active' }, { value: 'off', label: 'Switched off' }]} onChange={(x) => setActive(x === 'on')} />
      <p className="mut sm">Makes {v.kind === 'box' ? 'cartons' : 'labels'}. Switching a vendor off keeps its history and stops new requests.</p>
      {v.kind === 'label' && !c.snap.rateCard && <fieldset className="slabs"><legend>Price slabs (rate per piece)</legend>
        {slabs.map((s, n) => (
          <div className="slab" key={n}>
            <label className="sr" htmlFor={`sq${n}`}>Up to quantity</label><input id={`sq${n}`} type="number" min="1" inputMode="numeric" placeholder="Up to qty" value={s.upToQty} onChange={(e) => setSlabs(slabs.map((x, k) => (k === n ? { ...x, upToQty: e.target.value } : x)))} />
            <label className="sr" htmlFor={`sr${n}`}>Rate per piece</label><input id={`sr${n}`} type="number" min="0" step="0.01" inputMode="decimal" placeholder="₹ per piece" value={s.rate} onChange={(e) => setSlabs(slabs.map((x, k) => (k === n ? { ...x, rate: e.target.value } : x)))} />
            <button type="button" className="ib" aria-label={`Remove slab ${n + 1}`} onClick={() => setSlabs(slabs.filter((_, k) => k !== n))}><X size={18} aria-hidden="true" /></button>
          </div>))}
        <button type="button" className="btn sm" onClick={() => setSlabs([...slabs, { upToQty: '', rate: '' }])}><Plus size={16} aria-hidden="true" />Add a slab</button>
      </fieldset>}
      {err && <p className="flag" role="alert">{err}</p>}
    </Dlg>
  );
}

function ApproveD({ c, id }: { c: Ctx; id: string }) {
  const a = c.snap.approvals?.find((x) => x.id === id);
  if (!a) return null;
  return (
    <Dlg title={`Reminder to ${a.who}`} onClose={() => c.dlg(null)} foot={<><Cancel c={c} />
      <button className="btn" onClick={() => { c.dlg(null); void c.run(() => c.store.cancelReminder!(a), 'Reminder discarded. Nothing was sent.'); }}><X size={18} aria-hidden="true" />Discard</button>
      <button className="btn pri" onClick={() => { c.dlg(null); void c.run(() => c.store.approveReminder!(a), `Reminder to ${a.who} approved. It goes out from your Gmail within a few minutes.`); }}><SendIcon size={18} aria-hidden="true" />Approve and send</button></>}>
      <p className="mut">Prepared automatically {a.at}. Nothing is sent until you approve.</p>
      <p><b>To:</b> {a.to}{a.cc && <><br /><b>Copy to:</b> {a.cc}</>}<br /><b>Subject:</b> {a.subject}{a.files?.length ? <><br /><b>Attached:</b> {a.files.join(', ')}</> : null}</p>
      <div className="tw" dangerouslySetInnerHTML={{ __html: a.html.replace('<table ', '<table class="mt" ') }} />
    </Dlg>
  );
}

function CellD({ c, id, col }: { c: Ctx; id: string; col: string }) {
  const i = c.m.byId.get(id)!;
  const [v, setV] = useState(i.extra?.[col] ?? '');
  const save = (val: string) => { c.dlg(null); void c.run(() => c.store.setExtra(id, col, val), val ? `${col} saved.` : `${col} cleared.`); };
  return (
    <Dlg title={`${col} for ${i.code}`} onClose={() => c.dlg(null)} foot={<><Cancel c={c} />{(i.extra?.[col] ?? '') !== '' && <button className="btn" onClick={() => save('')}><X size={18} aria-hidden="true" />Clear</button>}<button className="btn pri" disabled={v === (i.extra?.[col] ?? '')} onClick={() => save(v)}><Save size={18} aria-hidden="true" />Save</button></>}>
      <p className="mut">PO {i.po}. Kept in your Google Sheet too.</p>
      <label htmlFor="cv">{col}</label><DatePick id="cv" autoFocus value={v} onChange={setV} base={c.snap.today} quick={[]} />
    </Dlg>
  );
}

function SettingsD({ c, section }: { c: Ctx; section: 'reminders' | 'customer' | 'email' | 'steps' }) {
  const cur = getSettings();
  const [grace, setGrace] = useState(String(cur.reminders.graceDays)), [vsub, setVsub] = useState(cur.reminders.vendorSubject);
  const [amode, setAmode] = useState(cur.reminders.auto.mode), [arep, setArep] = useState(cur.reminders.auto.repeat), [ahour, setAhour] = useState(String(cur.reminders.auto.hour));
  const [asub, setAsub] = useState(cur.customer.artworkSubject), [people, setPeople] = useState(() => { const l = cur.customer.senders.filter((x) => !x.startsWith('@')); return l.length ? l : ['']; }), [companies, setCompanies] = useState(cur.customer.senders.filter((x) => x.startsWith('@')));
  const [prefixes, setPrefixes] = useState(cur.customer.poPrefixes.join(', '));
  const [qsub, setQsub] = useState(cur.email.quoteSubject), [psub, setPsub] = useState(cur.email.poSubject), [gdrafts, setGdrafts] = useState(cur.email.gmailDrafts);
  const mk = (k: 'carton' | 'label') => cur.steps[k].map((n) => ({ orig: n, name: n }));
  const [sc, setSc] = useState(mk('carton')), [sl, setSl] = useState(mk('label'));
  const [err, setErr] = useState('');
  const titles = { reminders: 'Reminder rules', customer: `Client: ${c.snap.customerName}`, email: 'Vendor emails', steps: 'Production steps' };
  const save = () => {
    const next = { ...cur, reminders: { ...cur.reminders }, customer: { ...cur.customer }, email: { ...cur.email }, steps: { ...cur.steps } };
    const renames: { kind: 'carton' | 'label'; from: string; to: string }[] = [];
    if (section === 'reminders') {
      const g = Number(grace);
      if (!Number.isInteger(g) || g < 0 || g > 30) { setErr('Enter a whole number of days from 0 to 30.'); return; }
      if (!vsub.trim()) { setErr('Enter the reminder subject.'); return; }
      next.reminders = { graceDays: g, vendorSubject: vsub.trim(), auto: { mode: amode, repeat: arep, hour: Number(ahour) } };
    }
    if (section === 'customer') {
      if (!asub.trim()) { setErr('Enter the artwork reminder subject.'); return; }
      const typed = people.filter((x) => x.trim()), list = typed.map(cleanEmail), pre = prefixes.split(/[\s,;]+/).filter(Boolean).map((x) => x.toUpperCase());
      const badMail = list.indexOf(null), badPre = pre.find((x) => !/^[A-Z]{2,8}$/.test(x));
      if (badMail >= 0) { setErr(`"${typed[badMail]!.trim()}" is not an email address.`); return; }
      if (badPre) { setErr(`"${badPre}" is not the start of a PO number. Use 2 to 8 letters.`); return; }
      next.customer = { ...cur.customer, artworkSubject: asub.trim(), senders: [...new Set([...(list as string[]), ...companies])], poPrefixes: [...new Set(pre)] };
    }
    if (section === 'email') {
      if (!qsub.trim() || !psub.trim()) { setErr('Enter both subjects.'); return; }
      next.email = { quoteSubject: qsub.trim(), poSubject: psub.trim(), gmailDrafts: gdrafts };
    }
    if (section === 'steps') {
      for (const [k, list] of [['carton', sc], ['label', sl]] as const) {
        const names = list.map((x) => x.name.trim());
        if (!names.length || names.some((n) => !n)) { setErr('Every step needs a name, and each list needs at least one step.'); return; }
        if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) { setErr('Step names must be different from each other.'); return; }
        next.steps[k] = names;
        list.forEach((x) => { if (x.orig && x.orig !== x.name.trim()) renames.push({ kind: k, from: x.orig, to: x.name.trim() }); });
      }
    }
    c.dlg(null);
    void c.run(() => c.store.updateSettings!(next, renames), `${titles[section]} saved.`);
  };
  const domains = [...new Set([...companies, ...people.flatMap((p) => { const e = cleanEmail(p), d = e && companyDomain(e); return d ? [`@${d}`] : []; })])];
  const stepEd = (label: string, list: { orig: string; name: string }[], set: (l: { orig: string; name: string }[]) => void) => (
    <fieldset className="slabs"><legend>{label}</legend>
      {list.map((s, n) => (
        <div className="slab" key={n}>
          <label className="sr" htmlFor={`st${label}${n}`}>Step {n + 1}</label>
          <input id={`st${label}${n}`} type="text" value={s.name} onChange={(e) => set(list.map((x, k) => (k === n ? { ...x, name: e.target.value } : x)))} />
          <button type="button" className="ib" aria-label={`Move step ${n + 1} up`} disabled={n === 0} onClick={() => { const l = [...list]; [l[n - 1], l[n]] = [l[n]!, l[n - 1]!]; set(l); }}><ChevronUp size={18} aria-hidden="true" /></button>
          <button type="button" className="ib" aria-label={`Move step ${n + 1} down`} disabled={n === list.length - 1} onClick={() => { const l = [...list]; [l[n + 1], l[n]] = [l[n]!, l[n + 1]!]; set(l); }}><ChevronDown size={18} aria-hidden="true" /></button>
          <button type="button" className="ib" aria-label={`Remove step ${n + 1}`} disabled={list.length === 1} onClick={() => set(list.filter((_, k) => k !== n))}><X size={18} aria-hidden="true" /></button>
        </div>))}
      <button type="button" className="btn sm" onClick={() => set([...list, { orig: '', name: '' }])}><Plus size={16} aria-hidden="true" />Add a step</button>
    </fieldset>
  );
  return (
    <Dlg title={titles[section]} onClose={() => c.dlg(null)} foot={<><Cancel c={c} /><button className="btn pri" onClick={save}><Save size={18} aria-hidden="true" />Save</button></>}>
      {section === 'reminders' && <>
        <label htmlFor="sg">Offer a reminder when an item is more than this many days past due</label><input id="sg" type="number" min="0" max="30" inputMode="numeric" value={grace} onChange={(e) => setGrace(e.target.value)} />
        <label htmlFor="sv1">Subject for vendor delivery reminders</label><input id="sv1" type="text" value={vsub} onChange={(e) => setVsub(e.target.value)} />
        <p className="mut sm">The number of items is added after the subject.</p>
        <label>Automatic reminders</label>
        <Choice label="Automatic reminders" value={amode} options={[{ value: 'off', label: 'Off' }, { value: 'approve', label: 'Needs my approval' }, { value: 'auto', label: 'Send automatically' }]} onChange={(x) => setAmode(x as typeof amode)} />
        {amode !== 'off' && <>
          <label>How often</label>
          <Choice label="How often" value={arep} options={[{ value: 'once', label: 'Once per late item' }, { value: 'daily', label: 'Every day until fixed' }]} onChange={(x) => setArep(x as typeof arep)} />
          <label>Time of day (India time)</label>
          <Select label="Time of day" value={ahour} onChange={setAhour} options={Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: `${h % 12 === 0 ? 12 : h % 12}:00 ${h < 12 ? 'am' : 'pm'}` }))} />
          <p className="mut sm">{amode === 'approve' ? 'Late items are grouped into one email per vendor and wait for your approval on Today.' : 'Late items are grouped into one email per vendor and sent from your Gmail without asking.'} A reminder stops as soon as you log a reply or a new date, or the item is delivered.</p></>}</>}
      {section === 'customer' && <>
        <fieldset className="slabs"><legend>{c.snap.customerName} email addresses</legend>
          {people.map((p, n) => (
            <div className="slab" key={n}>
              <label className="sr" htmlFor={`ce${n}`}>Address {n + 1}</label>
              <input id={`ce${n}`} type="text" inputMode="email" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="name@company.com" value={p} onChange={(e) => setPeople(people.map((x, k) => (k === n ? e.target.value : x)))} />
              <button type="button" className="ib" aria-label={`Remove address ${n + 1}`} onClick={() => setPeople(people.filter((_, k) => k !== n))}><X size={18} aria-hidden="true" /></button>
            </div>))}
          <button type="button" className="btn sm" onClick={() => setPeople([...people, ''])}><Plus size={16} aria-hidden="true" />Add an address</button>
        </fieldset>
        <p className="mut sm">POs are read from all of these. An answer about a PO goes to the address that sent it. Any other mail goes to the first one.</p>
        {domains.length > 0 && <><label>Trust everyone at</label>
          <div className="chips" role="group" aria-label="Trust everyone at">{domains.map((d) => { const on = companies.includes(d); return <button key={d} type="button" className="chip" aria-pressed={on} onClick={() => setCompanies(on ? companies.filter((x) => x !== d) : [...companies, d])}><span className="ck" aria-hidden="true">{on && <Check size={14} />}</span>{d}</button>; })}</div>
          <p className="mut sm">Useful when POs come from many people there. The PDF still decides what is a PO.</p></>}
        <label htmlFor="ca">Subject for artwork reminders</label><input id="ca" type="text" value={asub} onChange={(e) => setAsub(e.target.value)} />
        <label htmlFor="cpp">PO numbers start with</label><input id="cpp" type="text" value={prefixes} onChange={(e) => setPrefixes(e.target.value)} />
        <p className="mut sm">A PDF from a new address with such a number is held, and the app asks you if it is from {c.snap.customerName}. The app also learns this from the POs you already have.</p></>}
      {section === 'email' && <>
        <label htmlFor="qs">Quote request subject</label><input id="qs" type="text" value={qsub} onChange={(e) => setQsub(e.target.value)} />
        <label htmlFor="ps">Purchase order subject</label><input id="ps" type="text" value={psub} onChange={(e) => setPsub(e.target.value)} />
        <p className="mut sm">Use {'{po}'} for the PO number and {'{vendor}'} for the vendor name. You can still edit each email before it is sent.</p>
        <label>Quote emails</label><Choice label="Quote emails" value={gdrafts ? 'drafts' : 'direct'} options={[{ value: 'drafts', label: 'Real Gmail drafts, I send each one' }, { value: 'direct', label: 'Send from the app (old way)' }]} onChange={(x) => setGdrafts(x === 'drafts')} /></>}
      {section === 'steps' && <>{stepEd('Cartons', sc, setSc)}{stepEd('Labels', sl, setSl)}
        <p className="mut sm">Renaming a step keeps the ticks already made. Removing a step hides it from new work and keeps its history.</p></>}
      {err && <p className="flag" role="alert">{err}</p>}
    </Dlg>
  );
}

export function Dialogs({ c, d }: { c: Ctx; d: DlgState | null }) {
  if (!d) return null;
  switch (d.t) {
    case 'rateMail': return <RateMailD c={c} po={d.po} />;
    case 'remind': return <Remind c={c} d={d} />;
    case 'date': return <DateD c={c} d={d} />;
    case 'reply': return <Reply c={c} d={d} />;
    case 'quote': return <Quote c={c} d={d} />;
    case 'award': return <Award c={c} d={d} />;
    case 'send': return <Send c={c} d={d} />;
    case 'deliver': return <Deliver c={c} d={d} />;
    case 'labelRates': return <LabelRatesD c={c} po={d.po} />;
    case 'failed': return <FailedD c={c} id={d.id} />;
    case 'labelOrder': return <LabelOrderD c={c} />;
    case 'rateCard': return <RateCardD c={c} />;
    case 'vendor': return <VendorD c={c} />;
    case 'approve': return <ApproveD c={c} id={d.id} />;
    case 'cell': return <CellD c={c} id={d.id} col={d.col} />;
    case 'settings': return <SettingsD c={c} section={d.section} />;
    case 'vendorEdit': return <VendorEditD c={c} vkey={d.key} />;
    case 'outbox': return <OutboxD c={c} id={d.id} />;
    case 'tracker': return <TrackerD c={c} vendor={d.vendor} />;
  }
}
void Pill;
