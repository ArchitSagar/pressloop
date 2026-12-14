import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { createDemoStore } from './demoStore';
import { createLiveStore, liveConfigured, supabase } from './liveStore';
import { makeModel } from './model';
import type { Ctx, DlgState, Flt, View } from './ctx';
import type { Snapshot, Store } from './store';
import { Dialogs } from './dialogs';
import { Tracker } from './tracker';
import { Inbox, Insights, POs, PoPage, Settings, Today, Vendors } from './views';

const NAV: [View, string, string][] = [['today', 'Today', '◉'], ['pos', 'POs', '▤'], ['tracker', 'Tracker', '▦'], ['inbox', 'Inbox', '✉'], ['vendors', 'Vendors', '☰'], ['insights', 'Insights', '▥']];
const VIEWS = ['today', 'pos', 'tracker', 'inbox', 'vendors', 'insights', 'settings'];

function Login() {
  const [email, setEmail] = useState(''), [pw, setPw] = useState(''), [msg, setMsg] = useState(''), [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setMsg('');
    const { error } = await supabase!.auth.signInWithPassword({ email, password: pw });
    if (error) setMsg(error.message);
    setBusy(false);
  };
  const magic = async () => {
    if (!email) { setMsg('Enter your email first.'); return; }
    const { error } = await supabase!.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin } });
    setMsg(error ? error.message : 'Check your email for the sign-in link.');
  };
  return (
    <div className="login">
      <div className="brand" style={{ paddingLeft: 0 }}><span className="logo" aria-hidden="true">P</span>PressLoop</div>
      <form className="card" onSubmit={submit}>
        <h2>Sign in</h2>
        <label htmlFor="em">Email</label><input id="em" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
        <label htmlFor="pw">Password</label><input id="pw" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" />
        {msg && <p className="errtxt" role="alert">{msg}</p>}
        <div className="row" style={{ marginTop: 12 }}><button className="btn pri" disabled={busy}>Sign in</button><button type="button" className="btn" onClick={magic}>Email me a link</button></div>
      </form>
    </div>
  );
}

function Shell({ store, onSignOut }: { store: Store; onSignOut?: () => void }) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [err, setErr] = useState('');
  const initial = location.hash.slice(1);
  const [view, setView] = useState<View>(VIEWS.includes(initial) ? (initial as View) : 'today');
  const [poId, setPoId] = useState<string | null>(null);
  const [flt, setFlt] = useState<Flt>({ q: '', type: 'all', st: 'open' });
  const [dlg, setDlg] = useState<DlgState | null>(null);
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState(0);
  const timer = useRef<number>();
  const mainRef = useRef<HTMLElement>(null);

  const reload = useCallback(async () => { try { setSnap(await store.load()); setErr(''); } catch (e) { setErr((e as Error).message); } }, [store]);
  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => { const h = () => { const v = location.hash.slice(1); if (VIEWS.includes(v)) setView(v as View); }; addEventListener('hashchange', h); return () => removeEventListener('hashchange', h); }, []);

  const say = useCallback((t: string) => { setToast(t); clearTimeout(timer.current); timer.current = window.setTimeout(() => setToast(''), 6500); }, []);
  const go = useCallback((v: View, po?: string) => { if (po) setPoId(po); setView(v); if (v !== 'po') history.replaceState(null, '', '#' + v); scrollTo(0, 0); mainRef.current?.focus({ preventScroll: true }); }, []);
  const run = useCallback(async (fn: () => Promise<void>, ok?: string) => { setBusy((n) => n + 1); try { await fn(); await reload(); if (ok) say(ok); } catch (e) { say('Something went wrong: ' + (e as Error).message); } finally { setBusy((n) => n - 1); } }, [reload, say]);

  const m = useMemo(() => (snap ? makeModel(snap, 'Biodeal') : null), [snap]);
  if (err && !snap) return <div className="login"><div className="card"><h2>Could not load</h2><p className="errtxt">{err}</p>{onSignOut && <button className="btn" onClick={onSignOut}>Sign out</button>}</div></div>;
  if (!snap || !m) return <div className="login"><p className="mut">Loading…</p></div>;

  const c: Ctx = { snap, m, store, go, dlg: setDlg, toast: say, run, flt, setFlt, poId };
  const newPos = snap.inbox.filter((x) => x.kind === 'po').length;
  const current = view === 'po' ? 'pos' : view;
  const nav = (
    <>
      {NAV.map(([k, l, ic]) => (
        <a key={k} href={`#${k}`} aria-current={current === k ? 'page' : undefined} onClick={(e) => { e.preventDefault(); go(k); }}>
          <span aria-hidden="true">{ic}</span>{l}{k === 'inbox' && newPos > 0 && <span className="badge">{newPos}<span className="sr"> new</span></span>}
        </a>))}
      <a className="only-desk" href="#settings" aria-current={view === 'settings' ? 'page' : undefined} onClick={(e) => { e.preventDefault(); go('settings'); }}><span aria-hidden="true">⚙</span>Settings</a>
    </>
  );
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <div className="app">
        <aside className="side">
          <div className="brand"><span className="logo" aria-hidden="true">P</span>PressLoop</div>
          <nav className="nav" aria-label="Main">{nav}</nav>
          <a className="syncchip" href="#settings" onClick={(e) => { e.preventDefault(); go('settings'); }}><span className="dot" />Google Sheet {snap.syncText}</a>
          {onSignOut && <button className="btn sm only-desk" onClick={onSignOut}>Sign out</button>}
        </aside>
        <div>
          <header className="top"><div className="brand"><span className="logo" aria-hidden="true">P</span>PressLoop</div><a className="btn sm" href="#settings" onClick={(e) => { e.preventDefault(); go('settings'); }}>Settings</a></header>
          <main id="main" tabIndex={-1} ref={mainRef}>
            {store.mode === 'demo' && <p className="note" style={{ marginBottom: 14 }}>Demo data. Nothing is saved or sent.</p>}
            {view === 'today' && <Today c={c} />}
            {view === 'pos' && <POs c={c} />}
            {view === 'tracker' && <Tracker c={c} />}
            {view === 'po' && <PoPage c={c} />}
            {view === 'inbox' && <Inbox c={c} />}
            {view === 'vendors' && <Vendors c={c} />}
            {view === 'insights' && <Insights c={c} />}
            {view === 'settings' && <Settings c={c} />}
          </main>
        </div>
      </div>
      {busy > 0 && <div className="busy" role="status" aria-live="polite"><span className="spin" aria-hidden="true" />Saving, please wait…</div>}
      {toast && <div id="toast" className="on" role="status"><span>{toast}</span></div>}
      <Dialogs c={c} d={dlg} />
    </>
  );
}

export function App() {
  const demoForced = new URLSearchParams(location.search).has('demo');
  const [session, setSession] = useState<Session | null | undefined>(liveConfigured && !demoForced ? undefined : null);
  const [store, setStore] = useState<Store | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!supabase || demoForced) return;
    void supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, [demoForced]);
  useEffect(() => {
    if (demoForced || !liveConfigured) { setStore(createDemoStore()); return; }
    if (!session) { setStore(null); return; }
    createLiveStore(supabase!).then(setStore).catch((e) => setErr(e.message));
  }, [session, demoForced]);
  if (liveConfigured && !demoForced) {
    if (session === undefined) return <div className="login"><p className="mut">Loading…</p></div>;
    if (!session) return <Login />;
    if (err) return <div className="login"><div className="card"><h2>Cannot open your business</h2><p className="errtxt">{err}</p><button className="btn" onClick={() => void supabase!.auth.signOut()}>Sign out</button></div></div>;
  }
  if (!store) return <div className="login"><p className="mut">Loading…</p></div>;
  return <Shell store={store} onSignOut={session ? () => void supabase!.auth.signOut() : undefined} />;
}
