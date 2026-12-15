import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { bridgeAge, draftStuck } from '@pressloop/core';
import type { BridgeFacts } from '@pressloop/core';
import type { OutboxView } from './store';

const useNow = (everyMs = 30_000) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), everyMs); return () => clearInterval(t); }, [everyMs]);
  return now;
};

/**
 * Amber steps shown on an email that has waited more than 10 minutes for the bridge. Shows nothing otherwise.
 * Hook-up in the outbox dialog: <DraftStuckHint o={o} />
 */
export function DraftStuckHint({ o }: { o: OutboxView }) {
  const now = useNow();
  if (!o.createdAtIso || !draftStuck({ status: o.status, createdAt: o.createdAtIso }, now)) return null;
  return (
    <div className="note bridge-hint" role="status">
      <p><AlertTriangle size={16} aria-hidden="true" /> <b>The Gmail draft has not been made after 10 minutes.</b> The bridge in Google Apps Script is not picking it up.</p>
      <ol>
        <li>Open script.google.com and open the PressLoop bridge project.</li>
        <li>Choose <b>bridgeCheck</b> in the function list at the top and press Run.</li>
        <li>Read the line that starts with VERDICT in the Execution log. It says what to fix, for example "TRIGGER MISSING: run install()".</li>
      </ol>
    </div>
  );
}

/**
 * Settings, Connections: when the bridge last ran, and its last failure.
 * Hook-up in Settings: <BridgeStatus bridge={c.snap.bridge} />  (bridge is undefined in demo and shows nothing)
 */
export function BridgeStatus({ bridge }: { bridge: BridgeFacts | undefined }) {
  const now = useNow(60_000);
  if (!bridge) return null;
  const age = bridgeAge(bridge.lastSeenIso, now);
  const bad = age.state !== 'ok' || !!bridge.error;
  return (
    <div className={`note bridge-status ${bad ? 'bad' : 'ok'}`} role="status">
      <p>{bad ? <AlertTriangle size={16} aria-hidden="true" /> : <CheckCircle2 size={16} aria-hidden="true" />} <b>Gmail bridge.</b> {age.text}</p>
      {bridge.error && <p className="sm">Last problem: {bridge.error.message} ({bridge.error.where})</p>}
      {age.state !== 'ok' && <p className="sm">In Apps Script run <b>bridgeCheck</b> and read the VERDICT line.</p>}
    </div>
  );
}
