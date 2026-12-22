import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { createDemoStore } from './demoStore';
import { mailTodos, useMails } from './mails';
import { createLiveStore, liveConfigured, supabase } from './liveStore';
import { makeModel } from './model';
import type { Ctx, DlgState, Flt, TkFlt, View } from './ctx';
import type { Snapshot, Store } from './store';
import { Dialogs } from './dialogs';
import { Tracker } from './tracker';
import { ArrowLeft, Search as SearchIcon, LogIn, BarChart3, CalendarCheck, Eye, EyeOff, FileText, KeyRound, ListChecks, LogOut, Inbox as InboxIcon, Lock, Mail, Moon, Settings as SettingsIcon, ShieldCheck, Ellipsis, Sun, Table2, Truck, TriangleAlert, Workflow } from 'lucide-react';
import { Inbox, POs, PoPage, Today, Vendors } from './views';
import { Insights, SheetPage, Settings } from './pages';
import { useTheme } from './theme';
import { refreshSubscription } from './pwa';
import { GlobalSearch, SearchBar } from './search';
import { endIntro, motion, MoreSheet, PageSkeleton } from './ui';

/** Sections that sit behind More in the phone tab bar, so the bar keeps five tabs. */
const MORE: View[] = ['sheet', 'vendors', 'insights', 'settings'];

const NAV: [View, string, ReactNode][] = [
  ['today', 'Today', <CalendarCheck size={20} />], ['pos', 'POs', <FileText size={20} />], ['tracker', 'Tracker', <ListChecks size={20} />], ['sheet', 'Sheet', <Table2 size={20} />],
  ['inbox', 'Inbox', <InboxIcon size={20} />], ['vendors', 'Vendors', <Truck size={20} />], ['insights', 'Insights', <BarChart3 size={20} />],
];
const VIEWS = ['today', 'pos', 'tracker', 'sheet', 'inbox', 'vendors', 'insights', 'settings'];

/** Email-link and 6-digit-code sign-in are built but switched off: they need SMTP. Set to true to bring them back. */
const EMAIL_LINK_LOGIN = false;

function Login() {
  const [email, setEmail] = useState(''), [pw, setPw] = useState(''), [msg, setMsg] = useState(''), [ok, setOk] = useState(false), [busy, setBusy] = useState(false), [show, setShow] = useState(false), [sent, setSent] = useState(false), [code, setCode] = useState('');
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setMsg(''); setOk(false);
    const { error } = await supabase!.auth.signInWithPassword({ email, password: pw });
    if (error) setMsg(error.message.toLowerCase().includes('invalid') ? 'That email or password is not right.' : error.message);
    setBusy(false);
  };
  const magic = async () => {
    if (!email) { setMsg('Enter your email first.'); return; }
    setBusy(true);
    const { error } = await supabase!.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin, shouldCreateUser: false } });
    setBusy(false);
    // An address with no account gets the same answer as one with an account, so the form cannot be used to find out who has one.
    const unknownAddress = !!error && /signups? not allowed|user not found/i.test(error.message);
    const failed = !!error && !unknownAddress;
    setOk(!failed);
    setSent(!failed);
    setMsg(failed ? error.message : 'Check your email. Open the link, or type the 6-digit code below.');
  };
  // The installed iPhone app cannot use the email link (it opens in Safari, which has its own storage), so the code is the way in there.
  const verify = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setMsg(''); setOk(false);
    const { error } = await supabase!.auth.verifyOtp({ email, token: code.trim(), type: 'email' });
    if (error) setMsg('That code is not right or has expired. Ask for a new one.');
    setBusy(false);
  };
  return (
    <div className="loginpage">
      <aside className="lbrand">
        <div className="brand"><img className="logo" src="/favicon.svg" alt="" width={28} height={28} />PressLoop</div>
        <h1>Every PO, every vendor, one clear page.</h1>
        <ul>
          <li><Workflow size={20} aria-hidden="true" /><span>POs read straight from Gmail and split into cartons and labels</span></li>
          <li><ListChecks size={20} aria-hidden="true" /><span>Production steps tracked for every item, late ones first</span></li>
          <li><ShieldCheck size={20} aria-hidden="true" /><span>Your data stays private to your business</span></li>
        </ul>
      </aside>
      <main className="lform">
        <form onSubmit={submit} aria-labelledby="lt">
          <div className="brand lmobile"><img className="logo" src="/favicon.svg" alt="" width={28} height={28} />PressLoop</div>
          <h2 id="lt">Sign in</h2>
          <p className="mut">Welcome back. Enter your details to open your business.</p>
          <label htmlFor="em">Email</label>
          <div className="inp"><Mail size={18} aria-hidden="true" /><input id="em" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" placeholder="you@company.com" required /></div>
          <label htmlFor="pw">Password</label>
          <div className="inp"><Lock size={18} aria-hidden="true" /><input id="pw" type={show ? 'text' : 'password'} value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" placeholder="Your password" required />
            <button type="button" className="ib" aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show} onClick={() => setShow(!show)}>{show ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}</button></div>
          {msg && <p className={ok ? 'okmsg' : 'errtxt'} role="alert">{!ok && <TriangleAlert size={16} aria-hidden="true" />}{msg}</p>}
          <button className="btn pri wide" type="submit" disabled={busy || !email || !pw}><LogIn size={18} aria-hidden="true" />{busy ? 'Signing in…' : 'Sign in'}</button>
          {EMAIL_LINK_LOGIN && <>
            <div className="or"><span>or</span></div>
            <button type="button" className="btn wide" onClick={magic} disabled={busy}><Mail size={18} aria-hidden="true" />Email me a sign-in link</button>
          </>}
        </form>
        {EMAIL_LINK_LOGIN && sent && (
          <form onSubmit={verify} aria-labelledby="ct" className="codeform">
            <h3 id="ct">Sign in with the code</h3>
            <label htmlFor="code">6-digit code from the email</label>
            <div className="inp"><KeyRound size={18} aria-hidden="true" /><input id="code" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} placeholder="123456" required /></div>
            <button className="btn pri wide" type="submit" disabled={busy || code.length !== 6}><LogIn size={18} aria-hidden="true" />Sign in with code</button>
          </form>
        )}
      </main>
    </div>
  );
}

/** Views with their own tab in the phone tab bar. There the tab bar is the way back, so the Back button is hidden on phones. */
const TAB_VIEWS: string[] = ['pos', 'tracker', 'inbox'];

function Shell({ store, onSignOut }: { store: Store; onSignOut?: () => void }) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [err, setErr] = useState('');
  const parse = (h: string): { v: View; po: string | null } => {
    const x = h.replace(/^#/, '');
    if (x.startsWith('po/')) return { v: 'po', po: decodeURIComponent(x.slice(3)) };
    return { v: VIEWS.includes(x) ? (x as View) : 'today', po: null };
  };
  const start = parse(location.hash);
  const [view, setView] = useState<View>(start.v);
  const [poId, setPoId] = useState<string | null>(start.po);
  const [flt, setFlt] = useState<Flt>({ q: '', type: 'all', st: 'open' });
  const [dlg, setDlg] = useState<DlgState | null>(null);
  const [tf, setTf] = useState<TkFlt>({ q: '', type: 'all', st: 'open', vendor: 'all', stuck: '' });
  const theme = useTheme();
  const [searching, setSearching] = useState(false);
  const [more, setMore] = useState(false);
  const barRef = useRef<HTMLInputElement>(null);
  useEffect(() => { const h = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (matchMedia('(min-width: 821px)').matches && barRef.current) barRef.current.focus(); else setSearching(true); } }; addEventListener('keydown', h); return () => removeEventListener('keydown', h); }, []);
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState(0);
  const timer = useRef<number>();
  const mainRef = useRef<HTMLElement>(null);
  // Motion: rows stagger in only on the first load of a session. After ~900ms the class goes and never comes back.
  const [intro, setIntro] = useState(motion.intro);
  useEffect(() => { if (!snap || !intro) return; const t = window.setTimeout(() => { endIntro(); setIntro(false); }, 900); return () => window.clearTimeout(t); }, [snap, intro]);

  const reload = useCallback(async () => { try { setSnap(await store.load()); setErr(''); } catch (e) { setErr((e as Error).message); } }, [store]);
  useEffect(() => { void reload(); }, [reload]);
  // The browser's own back and forward buttons move between screens, because every screen change is a history entry.
  useEffect(() => {
    if (history.state?.d == null) history.replaceState({ d: 0 }, '');
    const h = () => { const p = parse(location.hash); setView(p.v); setPoId(p.po); mainRef.current?.focus({ preventScroll: true }); };
    addEventListener('popstate', h);
    return () => removeEventListener('popstate', h);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const say = useCallback((t: string) => { setToast(t); clearTimeout(timer.current); timer.current = window.setTimeout(() => setToast(''), 6500); }, []);
  const go = useCallback((v: View, po?: string) => {
    const hash = v === 'po' && po ? '#po/' + encodeURIComponent(po) : '#' + v;
    if (location.hash !== hash) history.pushState({ d: (history.state?.d ?? 0) + 1 }, '', hash);
    if (po) setPoId(po);
    setView(v); scrollTo(0, 0); mainRef.current?.focus({ preventScroll: true });
  }, []);
  const back = useCallback(() => { if ((history.state?.d ?? 0) > 0) history.back(); else go('today'); }, [go]);
  const run = useCallback(async (fn: () => Promise<void>, ok?: string) => { setBusy((n) => n + 1); try { await fn(); await reload(); if (ok) say(ok); } catch (e) { say('Something went wrong: ' + (e as Error).message); await reload().catch(() => {}); } finally { setBusy((n) => n - 1); } }, [reload, say]);

  const mails = useMails(snap, store);
  const m = useMemo(() => (snap ? makeModel(snap, 'Biodeal') : null), [snap]);
  // The Gmail bridge works in the background, so refresh when the owner returns to the app, and every 20 seconds while a draft is waiting on it.
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === 'visible') void reload(); };
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, [reload]);
  const waitingOnBridge = !!snap?.outbox?.some((o) => o.pendingSync);
  useEffect(() => {
    if (!waitingOnBridge) return;
    const t = window.setInterval(() => void reload(), 20_000);
    return () => window.clearInterval(t);
  }, [waitingOnBridge, reload]);
  if (err && !snap) return <div className="login"><div className="card"><h2>Could not load</h2><p className="errtxt">{err}</p>{onSignOut && <button className="btn" onClick={onSignOut}><LogOut size={18} aria-hidden="true" />Sign out</button>}</div></div>;
  if (!snap || !m) return <PageSkeleton />;

  const c: Ctx = { snap, mails, m, store, go, dlg: setDlg, toast: say, run, flt, setFlt, poId, tf, setTf };
  const newPos = mailTodos(snap.inbox, mails, snap.customerName).length;
  const current = view === 'po' ? 'pos' : view;
  const nav = (
    <>
      {NAV.map(([k, l, ic]) => (
        <a key={k} href={`#${k}`} className={MORE.includes(k) ? 'only-desk' : undefined} aria-current={current === k ? 'page' : undefined} onClick={(e) => { e.preventDefault(); go(k); }}>
          <span aria-hidden="true">{ic}</span>{k === 'sheet' ? <><span className="only-desk-i">Progress sheet</span><span className="only-mob-i">Sheet</span></> : l}{k === 'inbox' && newPos > 0 && <span className="badge">{newPos}<span className="sr"> new</span></span>}
        </a>))}
      <a className="only-desk" href="#settings" aria-current={view === 'settings' ? 'page' : undefined} onClick={(e) => { e.preventDefault(); go('settings'); }}><span aria-hidden="true"><SettingsIcon size={20} /></span>Settings</a>
      <button type="button" className={`only-mob navmore ${MORE.includes(current) ? 'cur' : ''}`} aria-haspopup="dialog" aria-expanded={more} onClick={() => setMore(true)}><span aria-hidden="true"><Ellipsis size={20} /></span>More{MORE.includes(current) && <span className="sr"> (current section inside)</span>}</button>
    </>
  );
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <div className={intro ? 'app intro' : 'app'}>
        <aside className="side">
          <a className="brand" href="#today" aria-label="PressLoop, go to Today" onClick={(e) => { e.preventDefault(); go('today'); }}><img className="logo" src="/favicon.svg" alt="" width={28} height={28} />PressLoop</a>
          <nav className="nav" aria-label="Main">{nav}</nav>
          {/^connected|^synced/i.test(snap.syncText) && <a className="syncchip" href="#settings" onClick={(e) => { e.preventDefault(); go('settings'); }}><span className="dot" />Google Sheet {snap.syncText}</a>}
          <button className="btn sm only-desk themebtn" onClick={() => theme.set(theme.resolved === 'dark' ? 'light' : 'dark')}>{theme.resolved === 'dark' ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}{theme.resolved === 'dark' ? 'Light mode' : 'Dark mode'}</button>
          {onSignOut && <button className="btn sm only-desk signout" onClick={onSignOut}><LogOut size={16} aria-hidden="true" />Sign out</button>}
        </aside>
        <div>
          <header className="top"><a className="brand" href="#today" aria-label="PressLoop, go to Today" onClick={(e) => { e.preventDefault(); go('today'); }}><img className="logo" src="/favicon.svg" alt="" width={28} height={28} />PressLoop</a><span className="row" style={{ gap: 4 }}><button className="ib" aria-label="Search" onClick={() => setSearching(true)}><SearchIcon size={22} aria-hidden="true" /></button><button className="ib" aria-label={theme.resolved === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'} onClick={() => theme.set(theme.resolved === 'dark' ? 'light' : 'dark')}>{theme.resolved === 'dark' ? <Sun size={22} aria-hidden="true" /> : <Moon size={22} aria-hidden="true" />}</button><a className="ib" href="#settings" aria-label="Settings" onClick={(e) => { e.preventDefault(); go('settings'); }}><SettingsIcon size={22} aria-hidden="true" /></a></span></header>
          <main id="main" tabIndex={-1} ref={mainRef}>
            {store.mode === 'demo' && <p className="note" style={{ marginBottom: 14 }}>Demo data. Nothing is saved or sent.</p>}
            <SearchBar c={c} inputRef={barRef} />
            {view !== 'today' && <button type="button" className={`btn sm backbtn ${TAB_VIEWS.includes(view) ? 'tabback' : ''}`} onClick={back}><ArrowLeft size={16} aria-hidden="true" />Back</button>}
            {view === 'today' && <Today c={c} />}
            {view === 'pos' && <POs c={c} />}
            {view === 'tracker' && <Tracker c={c} />}
            {view === 'po' && <PoPage c={c} />}
            {view === 'inbox' && <Inbox c={c} />}
            {view === 'vendors' && <Vendors c={c} />}
            {view === 'insights' && <Insights c={c} />}
            {view === 'sheet' && <SheetPage c={c} />}
            {view === 'settings' && <Settings c={c} onSignOut={onSignOut} />}
          </main>
        </div>
      </div>
      {busy > 0 && <div className="busy" role="status" aria-live="polite"><span className="spin" aria-hidden="true" />Saving, please wait…</div>}
      {toast && <div id="toast" key={toast} className="on" role="status"><span>{toast}</span></div>}
      <Dialogs c={c} d={dlg} />
      {searching && <GlobalSearch c={c} onClose={() => setSearching(false)} />}
      {more && <MoreSheet current={current} onClose={() => setMore(false)} onPick={(k) => { setMore(false); go(k as View); }}
        items={[['sheet', 'Progress sheet', <Table2 size={20} />], ['vendors', 'Vendors', <Truck size={20} />], ['insights', 'Insights', <BarChart3 size={20} />], ['settings', 'Settings', <SettingsIcon size={20} />]]} />}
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
  useEffect(() => { if (session && supabase) void refreshSubscription(supabase); }, [session]);
  useEffect(() => {
    if (demoForced || !liveConfigured) { setStore(createDemoStore()); return; }
    if (!session) { setStore(null); return; }
    createLiveStore(supabase!).then(setStore).catch((e) => setErr(e.message));
  }, [session, demoForced]);
  if (liveConfigured && !demoForced) {
    if (session === undefined) return <PageSkeleton />;
    if (!session) return <Login />;
    if (err) return <div className="login"><div className="card"><h2>Cannot open your business</h2><p className="errtxt">{err}</p><button className="btn" onClick={() => void supabase!.auth.signOut()}><LogOut size={18} aria-hidden="true" />Sign out</button></div></div>;
  }
  if (!store) return <PageSkeleton />;
  return <Shell store={store} onSignOut={session ? () => void supabase!.auth.signOut() : undefined} />;
}
