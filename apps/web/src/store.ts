import type { BridgeFacts, OutboxStatus, ParsedPo, RateCard } from '@pressloop/core';

export type Kind = 'box' | 'label';
export type Stage = 'new' | 'quote_pending' | 'awarded' | 'in_production' | 'dispatched';

/** One PO item as the screens see it. */
export interface UItem {
  id: string;
  po: string;
  pd: string; // PO date (iso)
  kind: Kind;
  code: string;
  desc: string;
  qty: number;
  poRate: number;
  rep: boolean;
  artworkMissing: boolean;
  vendor: string | null; // vendor key
  usual: string | null;
  vendorRate: number | null;
  stage: Stage;
  due: string; // iso, estimated when est
  est: boolean;
  hold: boolean;
  delivered: boolean;
  rem: string;
  quotes: { vendor: string; rate: number | null }[];
  /** production step name -> date it was done (iso). Missing means not done. */
  steps?: Record<string, string>;
  /** label paper, once known */
  paper?: string | null;
  /** HSN code kept for this label, null for the one in Settings */
  hsn?: string | null;
  /** what the customer's rate card says for this label */
  cardRate?: number | null;
  /** quantity and date as first ordered: qty goes down with part deliveries and due can be moved. Null when not known. */
  orderedQty?: number | null;
  firstDue?: string | null;
  /** date the item was dispatched (iso), when known */
  deliveredOn?: string;
  /** progress-sheet columns kept by hand, by column name */
  extra?: Record<string, string>;
}

import type { AppSettings } from './settings';
export interface Slab { upToQty: number; rate: number }
export interface Vendor { key: string; name: string; kind: Kind; email: string; phone?: string; active?: boolean; slabs?: Slab[]; address?: string; gstin?: string; contact?: string }
export interface SheetInfo { url: string; last: string | null; history: { at: string; rows: number }[]; conflicts: { at: string; text: string }[] }
export interface Approval { cc?: string; id: string; who: string; to: string; subject: string; html: string; at: string; ids: string[]; files?: string[] }
export interface LogRow { at: string; text: string }
export interface QuoteResp { vendor: string; hours: number; n: number }
export interface Waiting { id: string; who: string; at: string; ids: string[] }
export interface Slip { po: string; code: string; from: string; to: string; reason: string; at: string }
/** The customer mail a PO came in, so a message about that PO can answer it. */
export interface PoMail { messageId: string; from: string; cc: string; subject: string }
export interface InboxMail { messageId: string; cc: string; /** Gmail found the sender to be fake */ fake: boolean; id: string; kind: string; from: string; subject: string; body: string; paths: string[]; receivedAt: string }
export interface Draft { vendorKey: string; to: string; cc?: string; /** the Gmail message this answers */ replyTo?: string; subject: string; html: string; attachments?: { name: string; bytes: Uint8Array }[] }

export interface LabelRate { rep: boolean; /** only when it was changed, null to go back to the one in Settings */ hsn?: string | null; itemId: string; paper: string | null; vendorRate: number | null; cardRate: number | null }
export interface FailedMail { cc?: string; id: string; to: string; subject: string; html: string; files: string[]; error: string; at: string }

/** One email kept as a real Gmail draft, as the screens see it. */
export interface OutboxView {
  id: string;
  kind: string;
  status: OutboxStatus;
  to: string;
  subject: string;
  html: string;
  /** UTC instant the email was queued, used to notice a draft the bridge never picked up */
  createdAtIso?: string;
  /** the change has not reached Gmail yet (the bridge runs every 5 minutes) */
  pendingSync: boolean;
  /** the app's version when Gmail was edited too */
  conflict: { to: string; subject: string; html: string } | null;
  gmailUrl: string;
  error: string | null;
  createdAt: string;
  sentVia: string | null;
}

/** What the tracker email or WhatsApp message for one vendor will list. */
export interface TrackerItem { itemId: string; code: string; desc: string; qty: number; due: string; step: string }

export interface Snapshot {
  today: string;
  vendors: Vendor[];
  items: UItem[];
  waiting: Waiting[];
  slips: Slip[];
  inbox: InboxMail[];
  syncText: string;
  /** every vendor including switched-off ones, for Settings */
  allVendors?: Vendor[];
  sheet?: SheetInfo;
  quoteResp?: QuoteResp[];
  /** vendors each PO's quote request was sent to */
  asked?: { po: string; vendor: string }[];
  account?: string;
  settings?: AppSettings;
  /** reminders the bridge prepared that wait for the owner's approval */
  approvals?: Approval[];
  reminderLog?: LogRow[];
  customerName: string;
  /** item code -> usual vendor key, for every item a vendor has printed before */
  usualByCode: Record<string, string>;
  /** emails kept as Gmail drafts: open ones, and those sent in the last week */
  outbox?: OutboxView[];
  /** last heartbeat and last failure of the Gmail bridge; absent in demo */
  bridge?: BridgeFacts;
  /** fixed label rates in use, null when none is loaded */
  rateCard: RateCard | null;
  /** PO number -> the mail it came in */
  poMail: Record<string, PoMail>;
  /** emails that did not go out */
  failedMail: FailedMail[];
}

export interface ImportRow {
  code: string; desc: string; qty: number; poRate: number; expected: string | null;
  kind: Kind; sr: number; rep: boolean; artworkMissing: boolean;
  paper?: string | null; vendorRate?: number | null; cardRate?: number | null;
}

export interface Store {
  mode: 'demo' | 'live';
  load(): Promise<Snapshot>;
  /** messageId is the Gmail message the PO came in, when it came by mail */
  importPo(po: ParsedPo, rows: ImportRow[], messageId?: string): Promise<void>;
  sendQuoteRequests(po: string, itemIds: string[], drafts: Draft[]): Promise<void>;
  /** same as sendQuoteRequests but each email becomes a real Gmail draft that the owner sends later */
  queueGmailDrafts(po: string, itemIds: string[], drafts: Draft[]): Promise<void>;
  editOutbox(id: string, patch: { to: string; subject: string }): Promise<void>;
  requestSend(id: string): Promise<void>;
  undoSend(id: string): Promise<void>;
  markSentViaGmail(id: string): Promise<void>;
  recreateDraft(id: string): Promise<void>;
  resolveConflict(id: string, keep: 'gmail' | 'app'): Promise<void>;
  cancelOutbox(id: string): Promise<void>;
  /** the open items of one vendor with the next step each, in the order the tracker lists them */
  trackerItems(vendorKey: string): Promise<TrackerItem[]>;
  /** creates one link per item and queues the tracker email as a Gmail draft. Returns how many items it lists. */
  queueTrackerEmail(vendorKey: string, origin: string): Promise<number>;
  /** creates one link to a page listing all of the vendor's open items, for WhatsApp */
  createVendorSession(vendorKey: string, origin: string): Promise<{ url: string; count: number }>;
  saveQuotes(q: { itemId: string; vendor: string; rate: number }[], inboxId?: string): Promise<void>;
  award(a: { itemId: string; vendor: string; rate: number | null; decidedBy: string }[]): Promise<void>;
  sendPo(po: string, kind: Kind, itemIds: string[], drafts: Draft[]): Promise<void>;
  saveRateCard(card: RateCard): Promise<void>;
  setLabelRates(rates: LabelRate[]): Promise<void>;
  resendFailed(id: string, to: string): Promise<void>;
  dismissFailed(id: string): Promise<void>;
  markArtwork(itemIds: string[]): Promise<void>;
  setStep(itemId: string, step: string, done: boolean): Promise<void>;
  recordDelivery(rows: { itemId: string; arrived: number }[]): Promise<void>;
  approveReminder?(a: Approval): Promise<void>;
  cancelReminder?(a: Approval): Promise<void>;
  setRemarks(itemId: string, text: string): Promise<void>;
  setExtra(itemId: string, col: string, value: string): Promise<void>;
  setDue(itemId: string, date: string, reason: string): Promise<void>;
  sendReminder(who: string, itemIds: string[], draft: Draft, send: boolean): Promise<void>;
  /** all mails of one reminder to the customer, queued together or not at all */
  remindCustomer(who: string, mails: { ids: string[]; draft: Draft }[]): Promise<void>;
  /** a mail to the customer that is not a reminder */
  writeCustomer(po: string, draft: Draft): Promise<void>;
  logReply(w: Waiting, date: string, reason: string): Promise<void>;
  addVendor(name: string, email: string, kind: Kind): Promise<void>;
  updateSettings?(s: AppSettings, renames: { kind: 'carton' | 'label'; from: string; to: string }[]): Promise<void>;
  /** remembers a customer address on top of the newest saved list */
  trustSender(email: string): Promise<void>;
  updateVendor?(key: string, patch: { name: string; email: string; phone: string; active: boolean; slabs?: Slab[]; address?: string; gstin?: string; contact?: string }): Promise<void>;
  markInboxDone(id: string): Promise<void>;
  fetchPdf?(path: string): Promise<Uint8Array>;
  /** demo only: make vendors reply to a quote request */
  simulateReplies?(po: string): Promise<void>;
}

/** Progress-sheet columns the owner fills in by hand. They are stored in the app and mirrored to the Google Sheet. */
export const EXTRA_COLS = ['CDR received', 'Approval sent', 'Approval received', 'PO sent date (cartons)', 'Invoice Qty', 'MRN QTY (pending)', 'Invoice No'] as const;
export const EXTRA_DATE = new Set<string>(['CDR received', 'Approval sent', 'Approval received', 'PO sent date (cartons)']);

export const REASONS = ['Vendor delay', 'Biodeal artwork late', 'Material shortage', 'Biodeal changed the order', 'Other'];
export const todayIso = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
