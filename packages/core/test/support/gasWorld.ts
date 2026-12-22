/**
 * A pretend Google account and Supabase for running bridge/*.gs in Node. It proves the bridge's logic and its
 * repeat-run behaviour. It does NOT prove anything about real Gmail, Apps Script quotas or PostgREST.
 */
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

export type Row = Record<string, unknown>;
type Fn = (...args: unknown[]) => unknown;

interface DraftRec { id: string; to: string; subject: string; html: string; threadId: string; msgId: string; dateMs: number }
interface SentRec { id: string; threadId: string; to: string; subject: string; dateMs: number; from: string }

export interface MailIn { id: string; from: string; to: string; subject: string; files: { name: string; type: string; size?: number }[]; spam?: boolean; cc?: string; replyTo?: string; auth?: string; date?: Date }

interface SendOpts { attachments?: { name: string }[]; cc?: string }
const sentWith = (o: SendOpts) => ({ ...(o.attachments ? { files: o.attachments.map((f) => f.name) } : {}), ...(o.cc ? { cc: o.cc } : {}) });

const OWNER = 'owner@press.test';
const TENANT = 'T1';
const bridgeFile = (name: string) => readFileSync(new URL(`../../../../bridge/${name}`, import.meta.url), 'utf8');

function matches(row: Row, query: URLSearchParams): boolean {
  for (const [key, cond] of query) {
    if (['select', 'order', 'limit', 'on_conflict'].includes(key)) continue;
    const v = row[key];
    const [op, ...rest] = cond.split('.');
    const arg = rest.join('.');
    if (op === 'eq' && String(v) !== arg) return false;
    if (op === 'in' && !arg.slice(1, -1).split(',').includes(String(v))) return false;
    if (op === 'is' && arg === 'null' && v !== null && v !== undefined) return false;
    if (op === 'not' && arg === 'is.null' && (v === null || v === undefined)) return false;
    if (op === 'gte' && !(String(v) >= arg)) return false;
  }
  return true;
}

export class World {
  tables: Record<string, Row[]> = { email_outbox: [], quote_requests: [], audit_log: [], notifications: [], vendors: [], email_inbox: [], tenant_settings: [], purchase_orders: [] };
  /** uploads of these paths fail */
  failUpload: ((path: string) => boolean) | null = null;
  aliases: string[] = [];
  attachmentReads = 0;
  drafts = new Map<string, DraftRec>();
  sent: SentRec[] = [];
  searches: string[] = [];
  requests = 0;
  pushSweeps = 0;
  sweepHeaders: Record<string, string>[] = [];
  lockHeld = false;
  failPatch: ((path: string, body: Row) => boolean) | null = null;
  createDraftFails = false;
  getDraftsFails = false;
  failGet: ((path: string) => boolean) | null = null;
  /** handler names of the project's triggers, as ScriptApp.getProjectTriggers() reports them */
  triggers: string[] = ['outboxTick'];
  legacySent: { to: string; subject: string; files?: string[]; cc?: string; inThread?: string }[] = [];
  /** mails pullInbox can find */
  inbox: MailIn[] = [];
  /** paths in the private bucket the bridge can read */
  storage = new Set<string>();
  props: Record<string, string>;
  private seq = 0;
  private ctx: Record<string, Fn>;

  constructor(files: string[] = ['Code.gs', 'Push.gs', 'Drafts.gs']) {
    const props: Record<string, string> = { SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_KEY: 'k', TENANT_ID: TENANT, PUSH_HOOK_SECRET: 's'.repeat(32) };
    this.props = props;
    const world = this;
    const sandbox = {
      console: { log() {}, warn() {}, error() {} },
      PropertiesService: { getScriptProperties: () => ({ getProperty: (k: string) => props[k] ?? null, setProperty: (k: string, v: string) => { props[k] = v; }, deleteProperty: (k: string) => { delete props[k]; } }) },
      UrlFetchApp: { fetch: (url: string, opts: { method: string; payload?: string; headers: Record<string, string> }) => world.fetch(url, opts) },
      ScriptApp: { getProjectTriggers: () => world.triggers.map((h) => ({ getHandlerFunction: () => h, getEventType: () => 'CLOCK' })) },
      LockService: { getScriptLock: () => ({ tryLock: () => (world.lockHeld ? false : (world.lockHeld = true)), releaseLock: () => { world.lockHeld = false; } }) },
      Utilities: {
        DigestAlgorithm: { SHA_256: 'sha256' },
        Charset: { UTF_8: 'utf8' },
        computeDigest: (_a: string, text: string) => [...require_('node:crypto').createHash('sha256').update(text, 'utf8').digest()].map((b: number) => (b > 127 ? b - 256 : b)),
        formatDate: (d: Date) => d.toISOString().slice(0, 13).replace(/\D/g, ''),
      },
      GmailApp: {
        createDraft: (to: string, subject: string, _plain: string, opts: { htmlBody: string }) => world.createDraft(to, subject, opts.htmlBody),
        getDrafts: () => { if (world.getDraftsFails) throw new Error('Exception: Authorization is required to perform that action.'); return [...world.drafts.values()].map((d) => world.draftObj(d)); },
        search: (q: string) => world.search(q),
        getAliases: () => world.aliases,
        getMessageById: (id: string) => { const m = world.inbox.find((x) => x.id === id); if (!m) throw new Error('Not found'); return world.mailThread(m).getMessages()[0]; },
        sendEmail: (to: string, subject: string, _p: string, o: SendOpts) => { world.legacySent.push({ to, subject, ...sentWith(o) }); },
      },
    };
    const context = createContext(sandbox);
    // bridge/Push.gs calls pushSweep through UrlFetchApp; count those calls instead
    runInContext(files.map(bridgeFile).join('\n'), context);
    this.ctx = context as unknown as Record<string, Fn>;
  }

  fn<T = unknown>(name: string): (...args: unknown[]) => T { return this.ctx[name] as (...args: unknown[]) => T; }
  run(name: string, ...args: unknown[]): unknown { return this.fn(name)(...args); }

  // ---- fake Supabase ----
  private fetch(url: string, opts: { method: string; payload?: string; headers: Record<string, string> }) {
    this.requests++;
    const u = new URL(url);
    const respond = (code: number, body: unknown) => ({ getResponseCode: () => code, getContentText: () => (body === undefined ? '' : JSON.stringify(body)) });
    if (u.pathname.startsWith('/functions/v1/')) { this.pushSweeps++; this.sweepHeaders.push(opts.headers); return respond(200, { sent: 0 }); }
    if (u.pathname.startsWith('/storage/v1/object/pressloop/') && opts.method === 'post') {
      if (this.failUpload?.(u.pathname)) throw new Error('Request failed 413');
      this.storage.add(decodeURIComponent(u.pathname.replace('/storage/v1/object/pressloop/', ''))); return respond(200, {}); }
    if (u.pathname.startsWith('/storage/v1/object/pressloop/')) {
      const found = this.storage.has(decodeURIComponent(u.pathname.replace('/storage/v1/object/pressloop/', '')));
      const blob = { name: '', setContentType() { return blob; }, setName(n: string) { blob.name = n; return blob; } };
      return { ...respond(found ? 200 : 404, undefined), getBlob: () => blob };
    }
    const table = this.tables[u.pathname.replace('/rest/v1/', '')];
    if (!table) return respond(404, { message: 'no table' });
    const prefer = opts.headers.Prefer ?? '';
    const body = opts.payload ? (JSON.parse(opts.payload) as Row | Row[]) : undefined;
    const method = opts.method.toLowerCase();
    if (method === 'get' && this.failGet?.(u.pathname + u.search)) return respond(500, { message: 'injected failure' });
    if (method === 'get') return respond(200, table.filter((r) => matches(r, u.searchParams)).map((r) => ({ ...r })));
    if (method === 'patch') {
      if (this.failPatch?.(u.pathname + u.search, body as Row)) return respond(500, { message: 'injected failure' });
      const hit = table.filter((r) => matches(r, u.searchParams));
      hit.forEach((r) => Object.assign(r, body));
      return respond(200, prefer.includes('return=representation') ? hit.map((r) => ({ ...r })) : undefined);
    }
    const added: Row[] = [];
    for (const row of Array.isArray(body) ? body : [body as Row]) {
      const dup = u.pathname.endsWith('/notifications') && table.some((r) => r.tenant_id === row.tenant_id && r.dedupe_key === row.dedupe_key);
      if (dup) continue;
      const keys = u.searchParams.get('on_conflict')?.split(',');
      const same = keys && table.find((r) => keys.every((k) => r[k] === row[k]));
      if (same) { if (prefer.includes('merge-duplicates')) Object.assign(same, row); continue; }
      const stored = { id: `${u.pathname.split('/').pop()}-${table.length + 1}`, ...row };
      table.push(stored);
      added.push({ ...stored });
    }
    return respond(201, prefer.includes('return=representation') ? added : undefined);
  }

  // ---- fake Gmail ----
  private msgObj(d: DraftRec) {
    return {
      getTo: () => d.to, getSubject: () => d.subject, getBody: () => `<div dir="ltr">${d.html}</div>`, getId: () => d.msgId,
      getThread: () => ({ getId: () => d.threadId }), getDate: () => new Date(d.dateMs),
    };
  }
  draftObj(d: DraftRec) {
    return {
      getId: () => d.id,
      getMessage: () => this.msgObj(d),
      update: (to: string, subject: string, _plain: string, opts: { htmlBody: string }) => { Object.assign(d, { to, subject, html: opts.htmlBody, msgId: `m${++this.seq}`, dateMs: Date.now() }); },
      send: () => {
        this.drafts.delete(d.id);
        const s: SentRec = { id: `s${++this.seq}`, threadId: d.threadId, to: d.to, subject: d.subject, dateMs: Date.now(), from: OWNER };
        this.sent.push(s);
        return { getId: () => s.id };
      },
      deleteDraft: () => { this.drafts.delete(d.id); },
    };
  }
  private createDraft(to: string, subject: string, html: string) {
    if (this.createDraftFails) throw new Error('Service invoked too many times');
    const n = ++this.seq;
    const d: DraftRec = { id: `dr${n}`, to, subject, html, threadId: `th${n}`, msgId: `m${n}`, dateMs: Date.now() };
    this.drafts.set(d.id, d);
    return this.draftObj(d);
  }
  private mailThread(m: MailIn) {
    const files = m.files.map((f) => ({ getName: () => f.name, getContentType: () => f.type, getBytes: () => [1], getSize: () => f.size ?? 1 }));
    return {
      getId: () => `t-${m.id}`, isInSpam: () => !!m.spam, moveToInbox: () => { m.spam = false; },
      getMessages: () => [{ getId: () => m.id, getFrom: () => m.from, getTo: () => m.to, getSubject: () => m.subject, getDate: () => m.date ?? new Date(), getPlainBody: () => 'Hello',
        getAttachments: () => { this.attachmentReads++; return files; }, getCc: () => m.cc ?? '', getReplyTo: () => m.replyTo ?? m.from, getHeader: () => m.auth ?? 'mx.test; dmarc=pass',
        reply: (_p: string, o: SendOpts) => { this.legacySent.push({ to: m.replyTo ?? m.from, subject: `Re: ${m.subject}`, inThread: `t-${m.id}`, ...sentWith(o) }); } }],
    };
  }
  private search(q: string): unknown[] {
    this.searches.push(q);
    if (q === 'in:sent from:me') return [{ getMessages: () => [{ getFrom: () => 'Someone <x@else.test>' }, { getFrom: () => `Owner <${OWNER}>` }] }, { getMessages: () => [{ getFrom: () => `Owner <${OWNER}>` }] }];
    if (q.includes('newer_than:3d')) return this.inbox.filter((m) => !q.includes('filename:pdf') || m.files.some((f) => /pdf/i.test(f.type + f.name))).map((m) => this.mailThread(m));
    const to = /to:(\S+)/.exec(q)?.[1] ?? '';
    const after = Number(/after:(\d+)/.exec(q)?.[1] ?? 0);
    const byThread = new Map<string, SentRec[]>();
    for (const s of this.sent) {
      if (!s.to.toLowerCase().includes(to.toLowerCase()) || Math.floor(s.dateMs / 1000) < after) continue;
      byThread.set(s.threadId, [...(byThread.get(s.threadId) ?? []), s]);
    }
    return [...byThread].map(([id, msgs]) => ({
      getId: () => id,
      getMessages: () => msgs.map((m) => ({ getTo: () => m.to, getSubject: () => m.subject, getDate: () => new Date(m.dateMs), getFrom: () => `Owner <${m.from}>` })),
    }));
  }

  // ---- test helpers ----
  queue(over: Row = {}): Row {
    const n = this.tables.email_outbox!.length + 1;
    const row: Row = {
      id: `ob${n}`, tenant_id: TENANT, kind: 'quote_request', to_email: `v${n}@vendor.test`, subject: `Quote PO${n}`,
      body_html: '<p>Hello</p><a href="https://app.test/v/x">Tap</a>', status: 'draft_requested', delivery_mode: 'gmail_draft', app_rev: 0, synced_rev: 0,
      attempts: 0, gmail_draft_id: null, gmail_thread_id: null, gmail_hash: null, claimed_at: null, conflict: null, error: null, sent_at: null, sent_via: null,
      created_at: new Date(Date.now() - 2000).toISOString(), ...over,
    };
    this.tables.email_outbox!.push(row);
    this.tables.quote_requests!.push({ id: `qr${n}`, tenant_id: TENANT, outbox_id: row.id, sent_at: null });
    return row;
  }
  row(id: string): Row { return this.tables.email_outbox!.find((r) => r.id === id)!; }
  gmailSend(draftId: string) { (this.draftObj(this.drafts.get(draftId)!).send as Fn)(); }
  gmailEdit(draftId: string, patch: Partial<DraftRec>) { Object.assign(this.drafts.get(draftId)!, patch, { msgId: `m${++this.seq}`, dateMs: Date.now() }); }
  snapshot(): string {
    // the heartbeat row moves on every run by design, so it is left out of the "nothing changed" comparison
    const tables = { ...this.tables, audit_log: this.tables.audit_log!.filter((a) => a.action !== 'bridge_heartbeat') };
    return JSON.stringify({ t: tables, d: [...this.drafts.values()], s: this.sent, l: this.legacySent });
  }
}

// vm sandbox objects cannot use `import`, so crypto is loaded once here
import { createRequire } from 'node:module';
const require_ = createRequire(import.meta.url);
