import { useCallback, useEffect, useRef, useState } from 'react';
import { BellOff, BellRing, Check, Download, Send, Share, Smartphone, SquarePlus, X } from 'lucide-react';
import { NOTIFY_INFO, NOTIFY_TYPES, normalizePrefs, type NotifyPrefs, type NotifyType } from '@pressloop/core';
import { exitThen } from './ui';
import { dismissInstallCard, installCardHidden, notificationPermission, pushSupport, useInstall, type PushApi, type TestOutcome } from './pwa';

/** Three steps for iOS, each with a small picture built from the same icons the phone shows. */
function IosSteps() {
  return (
    <ol className="isteps">
      <li>
        <span className="ill" aria-hidden="true"><span className="bar"><Share size={20} /></span></span>
        <span><b>Tap Share</b> in Safari, the square with an arrow pointing up.</span>
      </li>
      <li>
        <span className="ill" aria-hidden="true"><span className="sheetrow"><SquarePlus size={20} />Add to Home Screen</span></span>
        <span><b>Choose Add to Home Screen.</b> Scroll the list if you do not see it. Keep Open as Web App on.</span>
      </li>
      <li>
        <span className="ill" aria-hidden="true"><span className="addrow"><img src="/icon-192.png" alt="" width={28} height={28} /><span className="addbtn">Add</span></span></span>
        <span><b>Tap Add</b>, then open PressLoop from its Home Screen icon.</span>
      </li>
    </ol>
  );
}

/** Install help for this device. Shows the right thing for Android, iOS and everything else. */
export function InstallGuide() {
  const inst = useInstall();
  if (inst.installed) return <p className="okline"><Check size={18} aria-hidden="true" />PressLoop is installed on this device.</p>;
  if (inst.platform === 'ios') {
    return (
      <>
        <IosSteps />
        <p className="mut sm">Alerts on iPhone and iPad need iOS 16.4 or newer. You can turn them on only after opening PressLoop from the Home Screen icon. Use Safari for these steps, not another browser.</p>
      </>
    );
  }
  if (inst.canPrompt) return <button className="btn pri" onClick={() => void inst.prompt()}><Download size={18} aria-hidden="true" />Install PressLoop</button>;
  return <p className="mut">{inst.platform === 'android' ? 'Open the browser menu and choose Install app or Add to Home screen.' : 'Use your browser\'s menu and choose Install PressLoop.'}</p>;
}

/** Dismissible card at the top of Today. Hidden once installed, and for two weeks after it is dismissed. */
export function InstallCard() {
  const inst = useInstall();
  const [hidden, setHidden] = useState(installCardHidden);
  const card = useRef<HTMLElement>(null);
  if (inst.installed || hidden || (inst.platform !== 'android' && inst.platform !== 'ios')) return null;
  return (
    <aside className="icard" aria-label="Install PressLoop" ref={card}>
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}>
        <h2><Smartphone size={20} aria-hidden="true" />Put PressLoop on your Home Screen</h2>
        <button className="ib" aria-label="Hide this for 2 weeks" onClick={() => { dismissInstallCard(); exitThen(card.current, () => setHidden(true)); }}><X size={20} aria-hidden="true" /></button>
      </div>
      <p className="mut">Opens like an app and can alert you when a PO arrives or something runs late.</p>
      <InstallGuide />
    </aside>
  );
}

const permissionHelp = (platform: string) =>
  platform === 'ios' ? 'Alerts are blocked. Open iPhone Settings, then Notifications, then PressLoop, and allow notifications.' : 'Alerts are blocked for this site. Open the browser menu, then Site settings, then Notifications, and allow PressLoop.';

const outcomeText: Record<TestOutcome, string> = {
  sent: 'Test sent. It should appear on this device in a few seconds.',
  failed: 'The push service did not accept the test. Try again in a minute.',
  rate_limited: 'A test was just sent. Wait a minute and try again.',
  no_subscription: 'Turn on alerts on this device first.',
  demo: 'Demo mode: nothing is sent.',
  error: 'Could not send the test. Check your connection and that the push function is set up.',
};

/** Settings > Notifications: turn alerts on for this device, choose which kinds, send a test. */
export function NotificationSettings({ api, say }: { api: PushApi; say: (t: string) => void }) {
  const support = pushSupport();
  const inst = useInstall();
  const [on, setOn] = useState(false);
  const [prefs, setPrefsState] = useState<NotifyPrefs>(() => normalizePrefs(null));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  const refresh = useCallback(async () => { const d = await api.load(); setOn(d.subscribed); setPrefsState(d.prefs); }, [api]);
  useEffect(() => { void refresh().catch(() => undefined); }, [refresh]);

  const enable = async () => {
    setBusy(true); setResult('');
    const r = await api.enable();
    if (r === 'granted') { await refresh(); say('Alerts are on for this device.'); }
    else if (r === 'denied') setResult(permissionHelp(inst.platform));
    else if (r === 'unconfigured') setResult('Push is not set up for this site yet. See the push setup runbook.');
    else setResult('Could not turn on alerts. Try again.');
    setBusy(false);
  };
  const disable = async () => { setBusy(true); try { await api.disable(); setOn(false); say('Alerts are off for this device.'); } catch (e) { setResult((e as Error).message); } setBusy(false); };
  const flip = async (t: NotifyType) => {
    const next = { ...prefs, [t]: !prefs[t] };
    setPrefsState(next);
    try { await api.setPrefs(next); } catch (e) { setPrefsState(prefs); setResult((e as Error).message); }
  };
  const test = async () => { setBusy(true); setResult(outcomeText[await api.test().catch((): TestOutcome => 'error')]); setBusy(false); };

  if (support === 'needs-install-ios') return <p className="note">To get alerts on iPhone or iPad, add PressLoop to your Home Screen first (steps above), open it from the icon, then come back here.</p>;
  if (support === 'ios-too-old') return <p className="note">Alerts need iOS 16.4 or newer. Update iOS in Settings, General, Software Update.</p>;
  if (support === 'ios-use-safari') return <p className="note">Open this page in Safari first. Other browsers on iPhone cannot add PressLoop to the Home Screen.</p>;
  if (support === 'unsupported') return <p className="note">This browser cannot show alerts. Try Chrome on Android, or Safari on iOS 16.4 or newer.</p>;

  const blocked = notificationPermission() === 'denied';
  return (
    <>
      {blocked ? <p className="note">{permissionHelp(inst.platform)}</p> : on
        ? <p className="okline"><BellRing size={18} aria-hidden="true" />Alerts are on for this device.</p>
        : <p className="mut">Alerts are off on this device. Switches below are saved per device.</p>}
      <div className="row">
        {on
          ? <button className="btn" onClick={() => void disable()} disabled={busy}><BellOff size={18} aria-hidden="true" />Turn off alerts</button>
          : <button className="btn pri" onClick={() => void enable()} disabled={busy || blocked}><BellRing size={18} aria-hidden="true" />Turn on alerts</button>}
        <button className="btn" onClick={() => void test()} disabled={busy || !on}><Send size={18} aria-hidden="true" />Send test notification</button>
      </div>
      <div role="status" aria-live="polite">{result && <p className="mut sm" style={{ marginTop: 10 }}>{result}</p>}</div>
      <ul className="switches" aria-label="Which alerts to send">
        {NOTIFY_TYPES.map((t) => (
          <li key={t}>
            <label className="nsw">
              <span className="swtxt"><b>{NOTIFY_INFO[t].label}</b><span className="mut sm">{NOTIFY_INFO[t].hint}</span></span>
              <input type="checkbox" role="switch" checked={prefs[t]} disabled={!on} onChange={() => void flip(t)} />
              <span className="track" aria-hidden="true"><span className="knob" /></span>
            </label>
          </li>
        ))}
      </ul>
    </>
  );
}
