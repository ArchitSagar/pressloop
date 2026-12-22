import type { MailState } from './mails';
import type { Model } from './model';
import type { Kind, Snapshot, Store, Waiting } from './store';

export type View = 'today' | 'pos' | 'tracker' | 'po' | 'inbox' | 'vendors' | 'insights' | 'settings' | 'sheet';
export type DlgState =
  | { t: 'remind'; who: string; po?: string }
  | { t: 'date'; id: string }
  | { t: 'reply'; w: Waiting }
  | { t: 'quote'; po: string }
  | { t: 'award'; po: string }
  | { t: 'send'; po: string; kind: Kind }
  | { t: 'deliver'; po: string; kind: Kind }
  | { t: 'vendor' }
  | { t: 'labelRates'; po: string }
  | { t: 'rateMail'; po: string }
  | { t: 'failed'; id: string }
  | { t: 'labelOrder' }
  | { t: 'rateCard' }
  | { t: 'vendorEdit'; key: string }
  | { t: 'approve'; id: string }
  | { t: 'outbox'; id: string }
  | { t: 'tracker'; vendor: string }
  | { t: 'cell'; id: string; col: string }
  | { t: 'settings'; section: 'reminders' | 'customer' | 'email' | 'steps' };
export interface TkFlt { q: string; type: 'all' | Kind; st: 'open' | 'late' | 'done'; vendor: string; stuck: string }
export interface Flt { q: string; type: 'all' | Kind; st: string }
export interface Ctx {
  snap: Snapshot;
  /** what each waiting PO mail holds, by mail id */
  mails: Map<string, MailState>;
  m: Model;
  store: Store;
  go(v: View, po?: string): void;
  dlg(d: DlgState | null): void;
  toast(t: string): void;
  /** run a store action, reload, report errors */
  run(fn: () => Promise<void>, ok?: string): Promise<void>;
  flt: Flt;
  setFlt(f: Flt): void;
  poId: string | null;
  tf: TkFlt;
  setTf(f: TkFlt): void;
}
