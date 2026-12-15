import { useCallback, useEffect, useState } from 'react';
import { Check, CircleAlert, Clock3, Lock } from 'lucide-react';
import { createRateLimiter, handleVendorStep } from '@pressloop/core';
import { demoVendorPorts } from './demoVendor';
import { supabaseKey, supabaseUrl } from './liveStore';
import { fmt } from './model';

interface StepRow { name: string; state: 'done' | 'next' | 'later'; on: string | null }
interface Line { itemId: string; code: string; desc: string; qty: number; due: string; step: string | null; state: string; steps?: StepRow[] }
interface View { state: string; kind?: 'step' | 'session'; vendorName?: string; company?: string; items?: Line[] }
interface Done { itemId: string; step: string; date: string }

const demoLimiter = createRateLimiter(60, 60_000);

/** POST to the vendor-step function. Opening this page never records anything, only these two calls do. */
async function call(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!supabaseUrl) {
    const r = await handleVendorStep({ method: 'POST', body, ip: 'demo', nowMs: Date.now() }, demoVendorPorts(), demoLimiter);
    return r.body;
  }
  const res = await fetch(`${supabaseUrl}/functions/v1/vendor-step`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: supabaseKey ?? '' },
    body: JSON.stringify(body),
    referrerPolicy: 'no-referrer',
  });
  if (res.status === 429) return { state: 'busy' };
  if (!res.ok) throw new Error('Could not reach the server');
  return (await res.json()) as Record<string, unknown>;
}

/** Shown in the card right after a step is recorded, above the updated stepper. */
function Recorded({ line, done }: { line: Line; done: Done[] }) {
  const d = [...done].reverse().find((x) => x.itemId === line.itemId);
  if (!d) return null;
  return <p className="vp-msg ok" role="status"><Check size={22} aria-hidden="true" /><span><b>{d.step}</b> recorded on {fmt(d.date)}. This cannot be undone.</span></p>;
}

const MESSAGE: Record<string, string> = {
  invalid: 'This link is not valid. Please ask for a new one.',
  expired: 'This link has expired. Please ask for a new one.',
  used: 'This link was already used. The step is recorded.',
  already_done: 'This step is already recorded. Nothing to do.',
  out_of_order: 'The earlier steps are not marked done yet, so this one cannot be confirmed.',
  not_available: 'This job is not open any more.',
  all_done: 'All steps you can confirm are done.',
  busy: 'Too many tries. Wait a minute and open the link again.',
};

/**
 * Every step of one item in order, like the Tracker in the app: done steps with a tick and the date, the next step
 * highlighted with the one button on the card, later steps greyed with no action. `fresh` is the step just recorded,
 * which gets a short tick animation (none with reduced motion).
 */
function Stepper({ line, busy, fresh, onConfirm }: { line: Line; busy: string | null; fresh: string | null; onConfirm: (l: Line) => void }) {
  const steps = line.steps!;
  const canAct = line.state === 'ready' && !!line.step;
  const doneCount = steps.filter((s) => s.state === 'done').length;
  return (
    <>
      <p className="vp-prog" id={`vp-p-${line.itemId}`}><span className="tn">{doneCount} of {steps.length}</span> steps done</p>
      <ol className="vs" aria-describedby={`vp-p-${line.itemId}`}>
        {steps.map((s, n) => {
          const isNext = s.state === 'next' || (canAct && s.name === line.step && s.state !== 'done');
          const cls = s.state === 'done' ? 'done' : isNext ? 'next' : 'later';
          return (
            <li key={s.name} className={`vs-s ${cls} ${fresh === s.name && s.state === 'done' ? 'fresh' : ''}`} aria-current={isNext ? 'step' : undefined}>
              <span className="vs-m" aria-hidden="true">{s.state === 'done' ? <Check size={16} strokeWidth={3} /> : isNext ? <span className="vs-dot" /> : null}</span>
              <span className="vs-b">
                <span className="vs-n"><span className="sr">Step {n + 1}: </span>{s.name}</span>
                <span className="vs-d">{s.state === 'done' ? (s.on ? `Done ${fmt(s.on)}` : 'Done') : isNext ? 'Next step' : 'Later'}</span>
                {isNext && canAct && (
                  <button type="button" className="vp-btn" disabled={busy !== null} onClick={() => onConfirm(line)}>
                    {busy === line.itemId ? 'Saving…' : `Tap when ${line.step} is done`}
                  </button>)}
              </span>
            </li>);
        })}
      </ol>
    </>
  );
}

export function VendorPage({ token }: { token: string }) {
  const [view, setView] = useState<View | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<Done[]>([]);
  const [note, setNote] = useState('');

  useEffect(() => {
    document.title = 'Confirm a step';
    const tags = [{ name: 'robots', content: 'noindex, nofollow' }, { name: 'referrer', content: 'no-referrer' }].map((t) => Object.assign(document.createElement('meta'), t));
    document.head.append(...tags);
    return () => tags.forEach((t) => t.remove());
  }, []);

  const load = useCallback(async () => {
    try { setView((await call({ action: 'view', token })) as unknown as View); setProblem(''); } catch (e) { setProblem((e as Error).message); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);

  const confirm = async (line: Line) => {
    if (!line.step || busy) return;
    setBusy(line.itemId); setNote(''); setProblem('');
    try {
      const r = await call({ action: 'confirm', token, itemId: line.itemId, step: line.step });
      if (r.state === 'recorded') setDone((d) => [...d, { itemId: line.itemId, step: line.step!, date: String(r.date) }]);
      else setNote(MESSAGE[String(r.state)] ?? MESSAGE.invalid!);
      await load();
    } catch (e) { setProblem((e as Error).message + '. Nothing was recorded. Try again.'); }
    finally { setBusy(null); }
  };

  const items = view?.items ?? [];
  const lastFor = (itemId: string) => [...done].reverse().find((d) => d.itemId === itemId)?.step ?? null;
  const single = view?.kind === 'step';
  const blocked = view && view.state !== 'ready' && !items.length;

  return (
    <main className="vp" aria-live="polite">
      <header>
        <p className="vp-co">{view?.company ?? ' '}</p>
        <h1>{single ? 'Confirm this step' : 'Your open jobs'}</h1>
        {view?.vendorName && <p className="vp-who">{view.vendorName}</p>}
      </header>

      {!view && !problem && <p className="vp-msg"><Clock3 size={22} aria-hidden="true" />Loading…</p>}
      {problem && <p className="vp-msg bad" role="alert"><CircleAlert size={22} aria-hidden="true" />{problem}</p>}
      {note && <p className="vp-msg bad" role="alert"><CircleAlert size={22} aria-hidden="true" />{note}</p>}
      {blocked && <p className="vp-msg bad"><Lock size={22} aria-hidden="true" />{MESSAGE[view.state] ?? MESSAGE.invalid}</p>}

      {done.filter((d) => !items.find((i) => i.itemId === d.itemId)?.steps?.length).map((d) => {
        const line = items.find((i) => i.itemId === d.itemId);
        return <p key={d.itemId + d.step} className="vp-msg ok" role="status"><Check size={22} aria-hidden="true" />{line ? `${line.code}: ` : ''}{d.step} recorded on {fmt(d.date)}. It cannot be undone here.</p>;
      })}

      {single && items[0]?.steps?.length ? (
        <article className="vp-card">
          <h2>{items[0].code}</h2>
          <p>{items[0].desc}</p>
          <p className="vp-meta">{items[0].qty.toLocaleString('en-IN')} pcs · due {fmt(items[0].due)}</p>
          <Recorded line={items[0]} done={done} />
          <Stepper line={items[0]} busy={busy} fresh={lastFor(items[0].itemId)} onConfirm={(l) => void confirm(l)} />
          {items[0].state !== 'ready' && !done.some((d) => d.itemId === items[0]!.itemId) && items[0].state !== 'all_done' && <p className="vp-msg bad"><Lock size={22} aria-hidden="true" />{MESSAGE[items[0].state] ?? MESSAGE.invalid}</p>}
        </article>) : single && items[0] && (
        <article className="vp-card">
          <h2>{items[0].code}</h2>
          <p>{items[0].desc}</p>
          <p className="vp-meta">{items[0].qty.toLocaleString('en-IN')} pcs · due {fmt(items[0].due)}</p>
          {items[0].state === 'ready' && items[0].step ? (
            <>
              <p className="vp-ask">Is <b>{items[0].step}</b> done?</p>
              <button className="vp-btn" disabled={busy !== null} onClick={() => void confirm(items[0]!)}>{busy ? 'Saving…' : `Confirm: ${items[0].step} done`}</button>
              <p className="vp-fine">Today's date is recorded automatically. You cannot undo this.</p>
            </>
          ) : done.some((d) => d.itemId === items[0]!.itemId) ? null : <p className="vp-msg bad"><Lock size={22} aria-hidden="true" />{MESSAGE[items[0].state] ?? MESSAGE.invalid}</p>}
        </article>)}

      {!single && view?.state === 'ready' && (
        <>
          {!items.length && <p className="vp-msg">No open jobs right now.</p>}
          {items.map((i) => i.steps?.length ? (
            <article className="vp-card" key={i.itemId}>
              <h2>{i.code}</h2>
              <p>{i.desc}</p>
              <p className="vp-meta">{i.qty.toLocaleString('en-IN')} pcs · due {fmt(i.due)}</p>
              <Recorded line={i} done={done} />
              <Stepper line={i} busy={busy} fresh={lastFor(i.itemId)} onConfirm={(l) => void confirm(l)} />
              {i.state === 'all_done' && !done.some((d) => d.itemId === i.itemId) && <p className="vp-msg"><Check size={22} aria-hidden="true" />{MESSAGE.all_done}</p>}
            </article>) : (
            <article className="vp-card" key={i.itemId}>
              <h2>{i.code}</h2>
              <p>{i.desc}</p>
              <p className="vp-meta">{i.qty.toLocaleString('en-IN')} pcs · due {fmt(i.due)}</p>
              {i.state === 'ready' && i.step
                ? <button className="vp-btn" disabled={busy !== null} onClick={() => void confirm(i)}>{busy === i.itemId ? 'Saving…' : `Confirm: ${i.step} done`}</button>
                : <p className="vp-msg"><Check size={22} aria-hidden="true" />{MESSAGE[i.state] ?? 'Nothing to confirm.'}</p>}
            </article>))}
          <p className="vp-fine">Today's date is recorded automatically. A recorded step cannot be undone here.</p>
        </>)}
    </main>
  );
}
