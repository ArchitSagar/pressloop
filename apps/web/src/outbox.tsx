import { DraftStuckHint } from './bridgeStatus';
import { useEffect, useState, type ReactNode } from 'react';
import { ExternalLink, MessageCircle, Mail, RotateCcw, Send as SendIcon, Share2, Trash2, Undo2, Check, X } from 'lucide-react';
import { canEditOutbox, normalizePhone, previewDocument, whatsappText, whatsappUrl, type OutboxStatus } from '@pressloop/core';
import type { Ctx } from './ctx';
import { fmt } from './model';
import { businessName } from './settings';
import { Dlg, Pill } from './ui';
import type { OutboxView, TrackerItem } from './store';

const INFO: Record<OutboxStatus, { label: string; pill: string; hint: string }> = {
  draft: { label: 'Draft', pill: 'p-info', hint: '' },
  approved: { label: 'Queued', pill: 'p-info', hint: '' },
  draft_requested: { label: 'Making the Gmail draft', pill: 'p-soon', hint: 'Updating Gmail, up to 5 minutes.' },
  gmail_draft: { label: 'Draft in Gmail', pill: 'p-info', hint: 'Ready. Send it here or from Gmail.' },
  send_requested: { label: 'Sending', pill: 'p-soon', hint: 'Going out from your Gmail, up to 5 minutes. You can still undo.' },
  draft_missing: { label: 'Draft not found', pill: 'p-late', hint: 'It is not in Gmail drafts and not in Sent. Make it again, or mark it sent if you sent it.' },
  sent: { label: 'Sent', pill: 'p-done', hint: '' },
  cancelled: { label: 'Cancelled', pill: 'p-info', hint: '' },
  failed: { label: 'Failed', pill: 'p-late', hint: 'The bridge could not make or send this email after 5 tries.' },
};
const OPEN: OutboxStatus[] = ['draft_requested', 'gmail_draft', 'send_requested', 'draft_missing', 'failed'];

const KIND_LABEL: Record<string, string> = { quote_request: 'Quote request', other: 'Tracker', purchase_order: 'Purchase order', chase: 'Reminder' };

/** Today card: every email that is waiting in Gmail drafts, with its state. */
export function OutboxCard({ c }: { c: Ctx }) {
  const rows = (c.snap.outbox ?? []).filter((o) => OPEN.includes(o.status));
  if (!rows.length) return null;
  return (
    <section className="card obx" aria-labelledby="obxh">
      <h2 id="obxh">Emails in your Gmail drafts</h2>
      <p className="mut sm">Nothing goes out until you send it. Open one to check it, edit the address or subject, or send it.</p>
      <ul className="obx-list">
        {rows.map((o) => (
          <li key={o.id}>
            <div className="obx-main">
              <p className="obx-subj"><b>{o.subject}</b></p>
              <p className="mut sm obx-to">{KIND_LABEL[o.kind] ?? 'Email'} · to {o.to}</p>
              <p><Pill cls={INFO[o.status].pill}>{INFO[o.status].label}</Pill>{o.conflict && <Pill cls="p-late">Edited in two places</Pill>}</p>
              {(o.pendingSync || o.error) && <p className="mut sm">{o.error ? `Problem: ${o.error}` : INFO[o.status].hint || 'Updating Gmail, up to 5 minutes.'}</p>}
            </div>
            <div className="obx-act">
              {o.status === 'gmail_draft' && !o.conflict && <button className="btn sm pri" onClick={() => void c.run(() => c.store.requestSend(o.id), 'Send requested. It goes out from your Gmail within a few minutes.')}><SendIcon size={16} aria-hidden="true" />Send<span className="sr"> to {o.to}</span></button>}
              <button className="btn sm" onClick={() => c.dlg({ t: 'outbox', id: o.id })}><Mail size={16} aria-hidden="true" />Review<span className="sr"> email to {o.to}</span></button>
            </div>
          </li>))}
      </ul>
    </section>
  );
}

export function OutboxD({ c, id }: { c: Ctx; id: string }) {
  const o = c.snap.outbox?.find((x) => x.id === id);
  const [to, setTo] = useState(o?.to ?? ''), [subject, setSubject] = useState(o?.subject ?? '');
  if (!o) return null;
  const info = INFO[o.status];
  const editable = canEditOutbox(o.status);
  const changed = to.trim() !== o.to || subject.trim() !== o.subject;
  const act = (fn: () => Promise<void>, ok: string) => { c.dlg(null); void c.run(fn, ok); };
  const foot: ReactNode = (
    <>
      <button className="btn" onClick={() => c.dlg(null)}><X size={18} aria-hidden="true" />Close</button>
      {(o.status === 'draft_requested' || o.status === 'gmail_draft' || o.status === 'draft_missing') && <button className="btn" onClick={() => act(() => c.store.cancelOutbox(o.id), 'Email cancelled. The Gmail draft is removed within a few minutes.')}><Trash2 size={18} aria-hidden="true" />Cancel email</button>}
      {o.status === 'draft_missing' && <button className="btn" onClick={() => act(() => c.store.recreateDraft(o.id), 'The Gmail draft will be made again within a few minutes.')}><RotateCcw size={18} aria-hidden="true" />Make the draft again</button>}
      {(o.status === 'gmail_draft' || o.status === 'send_requested' || o.status === 'draft_missing') && <button className="btn" onClick={() => act(() => c.store.markSentViaGmail(o.id), 'Marked as sent.')}><Check size={18} aria-hidden="true" />Mark as sent via Gmail</button>}
      {o.status === 'send_requested' && <button className="btn" onClick={() => act(() => c.store.undoSend(o.id), 'Send cancelled. The draft stays in Gmail.')}><Undo2 size={18} aria-hidden="true" />Undo send</button>}
      {o.status === 'gmail_draft' && <button className="btn pri" disabled={!!o.conflict || changed} title={o.conflict ? 'Choose a version first' : changed ? 'Save your changes first' : undefined} onClick={() => act(() => c.store.requestSend(o.id), 'Send requested. It goes out from your Gmail within a few minutes.')}><SendIcon size={18} aria-hidden="true" />Send from Gmail</button>}
    </>
  );
  return (
    <Dlg title={`Email to ${o.to}`} onClose={() => c.dlg(null)} foot={foot}>
      <p><Pill cls={info.pill}>{info.label}</Pill></p>
      {(info.hint || o.pendingSync) && <p className="mut">{info.hint || 'Updating Gmail, up to 5 minutes.'}</p>}
      <DraftStuckHint o={o} />
      {o.error && <p className="flag" role="alert">{o.error}</p>}
      {o.status !== 'sent' && o.status !== 'draft_requested' && <p><a className="link" href={o.gmailUrl} target="_blank" rel="noopener noreferrer"><ExternalLink size={16} aria-hidden="true" /> Open in Gmail<span className="sr"> (opens a new tab)</span></a></p>}
      {o.conflict && (
        <div className="note" role="group" aria-label="Edited in two places">
          <p><b>This email was edited in Gmail and in the app.</b> The Gmail version is shown below. Sending is blocked until you choose.</p>
          <p className="mut sm">Your app version: to {o.conflict.to}, subject "{o.conflict.subject}"</p>
          <div className="row">
            <button className="btn sm" onClick={() => act(() => c.store.resolveConflict(o.id, 'gmail'), 'Kept the Gmail version.')}>Keep the Gmail version</button>
            <button className="btn sm" onClick={() => act(() => c.store.resolveConflict(o.id, 'app'), 'Your app version will replace the Gmail draft within a few minutes.')}>Use my app version</button>
          </div>
        </div>)}
      {editable ? (
        <>
          <label htmlFor="obto">To</label><input id="obto" type="email" value={to} onChange={(e) => setTo(e.target.value)} />
          <label htmlFor="obsub">Subject</label><input id="obsub" type="text" value={subject} onChange={(e) => setSubject(e.target.value)} />
          <div className="row"><button className="btn sm" disabled={!changed || !to.trim() || !subject.trim()} onClick={() => act(() => c.store.editOutbox(o.id, { to: to.trim(), subject: subject.trim() }), 'Saved. Gmail is updated within a few minutes.')}>Save address and subject</button></div>
          <p className="mut sm">The message text is edited in Gmail. If you change it there, this page shows the Gmail version.</p>
        </>
      ) : <p className="mut"><b>Subject:</b> {o.subject}</p>}
      <p className="mut sm" id="obprev">Preview of what Gmail holds</p>
      <iframe className="obx-prev" title="Email preview" sandbox="" srcDoc={previewDocument(o.html)} aria-describedby="obprev" />
    </Dlg>
  );
}

export function TrackerD({ c, vendor }: { c: Ctx; vendor: string }) {
  const v = (c.snap.allVendors ?? c.snap.vendors).find((x) => x.key === vendor);
  const [items, setItems] = useState<TrackerItem[] | null>(null);
  const [problem, setProblem] = useState('');
  const [link, setLink] = useState<{ url: string; count: number } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { let live = true; c.store.trackerItems(vendor).then((r) => { if (live) setItems(r); }).catch((e: Error) => { if (live) setProblem(e.message); }); return () => { live = false; }; }, [c.store, vendor]);
  if (!v) return null;
  const phone = v.phone ? normalizePhone(v.phone) : null;
  const text = link ? whatsappText(v.name, businessName, link.count, link.url) : '';
  const prepare = async () => {
    setBusy(true); setProblem('');
    try { setLink(await c.store.createVendorSession(vendor, location.origin)); } catch (e) { setProblem((e as Error).message); } finally { setBusy(false); }
  };
  // One synchronous call from the tap: share sheets refuse to open if the tap has already been spent waiting for the network.
  const share = () => {
    if (typeof navigator.share === 'function') navigator.share({ text }).catch(() => undefined);
    else window.open(whatsappUrl(phone, text), '_blank', 'noopener');
  };
  const draft = () => { c.dlg(null); void c.run(async () => { await c.store.queueTrackerEmail(vendor, location.origin); }, 'Tracker email is being made as a Gmail draft. Open it, check it and send it.'); };
  return (
    <Dlg title={`Send tracker to ${v.name}`} onClose={() => c.dlg(null)} foot={<button className="btn" onClick={() => c.dlg(null)}><X size={18} aria-hidden="true" />Close</button>}>
      {problem && <p className="flag" role="alert">{problem}</p>}
      {!items && !problem && <p className="mut">Loading their open items…</p>}
      {items && !items.length && <p className="mut">Nothing to track. {v.name} has no open items in production.</p>}
      {items && items.length > 0 && (
        <>
          <p className="mut">Each item gets one big button for its next step. The vendor taps it, then confirms once. The date is recorded automatically. No customer name and no rates are shown.</p>
          <ul className="trk-list">{items.map((i) => <li key={i.itemId}><b>{i.code}</b> <span className="mut">{i.qty.toLocaleString('en-IN')} pcs · due {fmt(i.due)}</span><span className="pill p-info">Next: {i.step}</span></li>)}</ul>
          <h3 className="trk-h">By email</h3>
          <p className="mut sm">{v.email ? `Saved as a Gmail draft to ${v.email}. You read it and tap send.` : 'Add this vendor\'s email in Settings, Vendors first.'}</p>
          <button className="btn pri" disabled={!v.email} onClick={draft}><Mail size={18} aria-hidden="true" />Make Gmail draft</button>
          <h3 className="trk-h">By WhatsApp</h3>
          <p className="mut sm">{phone ? `Opens WhatsApp for ${v.name}. You read the message and tap send yourself.` : 'No phone number saved for this vendor. WhatsApp will ask you to pick the chat. Save the number in Settings, Vendors to skip that.'} Works with normal WhatsApp.</p>
          {!link ? <button className="btn" onClick={() => void prepare()} disabled={busy}><MessageCircle size={18} aria-hidden="true" />{busy ? 'Making the link…' : 'Prepare WhatsApp link'}</button> : (
            <>
              <label htmlFor="wam">Message that will be shared</label>
              <textarea id="wam" className="short" readOnly value={text} />
              <div className="row">
                <button className="btn pri" onClick={share}><Share2 size={18} aria-hidden="true" />Share on WhatsApp</button>
                <a className="btn" href={whatsappUrl(phone, text)} target="_blank" rel="noopener noreferrer"><MessageCircle size={18} aria-hidden="true" />Open WhatsApp chat<span className="sr"> (opens a new tab)</span></a>
              </div>
              <p className="mut sm">The link works for 14 days. Each step can be confirmed once.</p>
            </>)}
        </>)}
    </Dlg>
  );
}

export type { OutboxView };
