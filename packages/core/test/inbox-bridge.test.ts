import { describe, expect, it } from 'vitest';
import { World, type MailIn } from './support/gasWorld';

const world = (customer: object = { senders: ['po@cust.test', 'orders@cust.test', '@group.test'], poPrefixes: ['BTPM', 'NBTOP'] }) => {
  const w = new World();
  w.tables.vendors!.push({ tenant_id: 'T1', email: 'vendor@x.test' });
  w.tables.tenant_settings = [{ tenant_id: 'T1', updated_at: '2026-12-22T10:00:00+00:00', settings: { customer } }];
  return w;
};
const pdf = { name: 'order.pdf', type: 'application/pdf' };
const kinds = (w: World, ...mails: Partial<MailIn>[]) => {
  w.inbox = mails.map((m, n) => ({ id: `g${n}`, from: 'po@cust.test', to: 'owner@press.test', subject: 'Hello', files: [], ...m }));
  for (let n = 0; n < 3; n++) { try { w.run('pullInbox'); } catch { /* reported by the bridge itself */ } }
  return w.tables.email_inbox!.map((r) => r.kind);
};

describe('which mails come in', () => {
  it('keeps every PDF of a mail with several POs, once over three runs', () => {
    const w = world();
    expect(kinds(w, { subject: 'Fwd: BTPM260001 , NBTOP26003', files: [pdf, { name: 'BTPM260001.PDF', type: 'application/octet-stream' }, { name: 'logo.png', type: 'image/png' }] })).toEqual(['po']);
    expect(w.tables.email_inbox![0]!.attachment_paths).toHaveLength(2);
    expect(w.storage.size).toBe(2);
  });
  it('knows all addresses of the customer, one by one or by company', () => expect(kinds(world(), { files: [pdf] }, { from: 'Name <orders@cust.test>', files: [pdf] }, { from: 'any@group.test', files: [pdf] }, { from: 'any@nogroup.test', files: [pdf] })).toEqual(['po', 'po', 'po']));
  it('holds a PO from a new address, by its subject or its file name', () => expect(kinds(world(), { from: 'new@else.test', subject: 'BTPM260009', files: [pdf] }, { from: 'new@else.test', files: [{ name: 'NBTOP26009_TEST.pdf', type: 'application/pdf' }] })).toEqual(['unknown', 'unknown']));
  it('leaves other mail in Gmail: bills, other numbers, no PDF', () => expect(kinds(world(), { from: 'shop@else.test', subject: 'Invoice INVX260009', files: [pdf] }, { from: 'shop@else.test', subject: 'about BTPM260009' }, { from: 'shop@else.test', files: [pdf] })).toEqual([]));
  it('leaves the owner\'s own orders to a vendor alone', () => expect(kinds(world(), { from: 'owner@press.test', to: 'Vendor <vendor@x.test>', subject: 'Purchase order BTPM260001', files: [pdf] })).toEqual([]));
  it('keeps artwork mail of the customer apart, and a named PO without a PDF is not lost', () => expect(kinds(world(), { subject: 'Artwork for the label' }, { subject: 'BTPM260010 please see' })).toEqual(['artwork', 'po']));
  it('without PO prefixes only known addresses come in, as before', () => {
    const w = world({ senders: ['po@cust.test'] });
    expect(kinds(w, { files: [pdf] }, { from: 'new@else.test', subject: 'BTPM260009', files: [pdf] })).toEqual(['po']);
    expect(w.searches.filter((q) => q.includes('filename:pdf'))).toEqual([]);
  });
  it('learns how PO numbers start from the POs already in the app', () => {
    const w = world({ senders: ['po@cust.test'] });
    w.tables.purchase_orders!.push({ tenant_id: 'T1', po_number: 'BTPM260001' });
    expect(kinds(w, { from: 'new@else.test', subject: 'BTPM 260009', files: [pdf] })).toEqual(['unknown']);
  });
  it('moves a known sender out of Spam, but not a new one', () => {
    const w = world();
    kinds(w, { files: [pdf], spam: true }, { from: 'new@else.test', subject: 'BTPM260009', files: [pdf], spam: true });
    expect(w.inbox.map((m) => !!m.spam)).toEqual([false, true]);
  });
});

describe('the list in Settings decides', () => {
  it('takes over the old script list once, and afterwards only Settings counts', () => {
    const w = world({ email: 'First@cust.test', artworkSubject: 'Keep me' });
    w.props.CUSTOMER_EMAILS = 'po@cust.test, first@cust.test';
    w.tables.tenant_settings![0]!.settings = { ...(w.tables.tenant_settings![0]!.settings as object), labelsOnly: true };
    expect(kinds(w, { files: [pdf] })).toEqual(['po']);
    expect(w.tables.tenant_settings).toHaveLength(1);
    const saved = w.tables.tenant_settings![0]!.settings as { labelsOnly: boolean; customer: { senders: string[]; artworkSubject: string } };
    expect(saved).toMatchObject({ labelsOnly: true, customer: { artworkSubject: 'Keep me', senders: ['first@cust.test', 'po@cust.test'] } });
    (w.tables.tenant_settings![0]!.settings as typeof saved).customer.senders = ['first@cust.test'];
    expect(kinds(w, { id: 'n1', files: [pdf] }, { id: 'n2', from: 'first@cust.test', files: [pdf] })).toEqual(['po', 'po']);
    expect(w.tables.email_inbox!.map((r) => r.gmail_message_id)).toEqual(['g0', 'n2']);
  });
  it('still takes over the old list when the app saved an empty one first', () => {
    const w = world({ senders: [] });
    w.props.CUSTOMER_EMAILS = 'po@cust.test';
    expect(kinds(w, { files: [pdf] })).toEqual(['po']);
  });
  it('does not overwrite settings saved in the same moment, and copies the list on the next run', () => {
    const w = world({ senders: [] });
    w.props.CUSTOMER_EMAILS = 'po@cust.test';
    const row = w.tables.tenant_settings![0]!;
    // the owner saves between the bridge's read and its write
    w.failPatch = (p) => { if (p.includes('tenant_settings')) { Object.assign(row, { updated_at: 'later', settings: { labelsOnly: false, customer: { senders: ['new@cust.test'] } } }); w.failPatch = null; } return false; };
    w.run('pullInbox');
    expect(row.settings).toEqual({ labelsOnly: false, customer: { senders: ['new@cust.test'] } });
    w.run('pullInbox');
    expect(row.settings).toEqual({ labelsOnly: false, customer: { senders: ['new@cust.test', 'po@cust.test'] } });
  });
  it('works with no settings row at all', () => {
    const w = world();
    w.tables.tenant_settings = [];
    expect(kinds(w, { files: [pdf] })).toEqual([]);
  });
});

describe('fake senders and the owner', () => {
  it('reads the real address, not one written in the name', () => {
    const w = world();
    expect(kinds(w, { from: '"<po@cust.test>" <evil@bad.test>', files: [pdf] }, { from: '"<po@cust.test>" <evil@bad.test>', subject: 'BTPM260009', files: [pdf], spam: true })).toEqual(['unknown']);
    expect(w.tables.email_inbox![0]!.from_email).toBe('evil@bad.test');
    expect(w.inbox[1]!.spam).toBe(true);
  });
  it('marks a mail that Gmail found to be fake and leaves it in Spam', () => {
    const w = world();
    kinds(w, { files: [pdf], spam: true, auth: 'mx.google.com; spf=fail; dmarc=fail (p=NONE)' });
    expect(w.tables.email_inbox![0]).toMatchObject({ kind: 'po', sender_failed: true });
    expect(w.inbox[0]!.spam).toBe(true);
  });
  it('a vendor address inside a longer one is not the vendor', () => expect(kinds(world(), { from: 'vendor@x.test.evil.test' }, { from: 'Vendor <vendor+a@x.test>' })).toEqual(['vendor_reply']));
  it('never asks about mail the owner sent', () => {
    expect(kinds(world(), { from: 'owner@press.test', to: 'friend@else.test', subject: 'Fwd: BTPM260001', files: [pdf] })).toEqual([]);
    const w = world({ senders: ['owner@press.test'], poPrefixes: ['BTPM'] });
    expect(kinds(w, { from: 'owner@press.test', to: 'vendor@x.test', subject: 'BTPM260001', files: [pdf] }, { from: 'owner@press.test', to: 'owner@press.test', subject: 'BTPM260001', files: [pdf] })).toEqual(['po']);
  });
  it('keeps who else was on the mail, without the owner and the sender', () => {
    const w = world();
    kinds(w, { files: [pdf], to: 'Owner <owner@press.test>', cc: '"Boss, The" <boss@cust.test>, po@cust.test' });
    expect(w.tables.email_inbox![0]!.cc).toBe('boss@cust.test');
  });
});

describe('one bad mail', () => {
  it('does not stop the others, and is reported', () => {
    const w = world();
    w.failUpload = (p) => p.includes('g0-');
    expect(kinds(w, { files: [pdf] }, { files: [pdf] })).toEqual(['po']);
    expect(w.tables.audit_log!.filter((a) => a.action === 'bridge.error')).toHaveLength(1);
    w.failUpload = null;
    w.run('pullInbox');
    expect(w.tables.email_inbox).toHaveLength(2);
  });
  it('a file that is too big still brings the mail in', () => {
    const w = world();
    expect(kinds(w, { files: [{ ...pdf, size: 4e7 }] })).toEqual(['po']);
    expect([w.storage.size, (w.tables.email_inbox![0]!.attachment_paths as string[]).length]).toEqual([0, 1]);
  });
  it('old mail in a busy thread is left alone', () => expect(kinds(world(), { files: [pdf], date: new Date(Date.now() - 9 * 864e5) })).toEqual([]));
  it('attachments of a stranger are read once, not on every run', () => {
    const w = world();
    kinds(w, { from: 'shop@else.test', files: [pdf] });
    expect(w.attachmentReads).toBe(1);
  });
});

describe('answering a customer mail', () => {
  const send = (over: object, mail: Partial<MailIn> = {}) => {
    const w = world();
    w.inbox = [{ id: 'g1', from: 'PO <po@cust.test>', to: 'owner@press.test', subject: 'BTPM260001', files: [], ...mail }];
    w.queue({ status: 'approved', delivery_mode: 'direct', to_email: 'po@cust.test', subject: 'Re: BTPM260001', cc_emails: 'boss@cust.test', reply_to_message_id: 'g1', ...over });
    w.run('sendApprovedRows'); w.run('sendApprovedRows');
    return w.legacySent;
  };
  it('goes to the sender in the same thread with the others in copy, once', () => expect(send({})).toEqual([{ to: 'PO <po@cust.test>', subject: 'Re: BTPM260001', inThread: 't-g1', cc: 'boss@cust.test' }]));
  it('goes as a new mail when the owner changed the address, the mail asks for another one, or it is gone', () => {
    const fresh = (to: string) => [{ to, subject: 'Re: BTPM260001', cc: 'boss@cust.test' }];
    expect(send({ to_email: 'other@cust.test' })).toEqual(fresh('other@cust.test'));
    expect(send({}, { replyTo: 'evil@bad.test' })).toEqual(fresh('po@cust.test'));
    expect(send({}, { replyTo: 'X <hidden@evil.test>, PO <po@cust.test>' })).toEqual(fresh('po@cust.test'));
    expect(send({ reply_to_message_id: 'gone' })).toEqual(fresh('po@cust.test'));
  });
});
