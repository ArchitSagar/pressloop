import { describe, expect, it } from 'vitest';
import { bridgeFacts } from '../src/index';
import { World } from './support/gasWorld';

const PDF = 'T1/outgoing/0f0e/Labels-Purchase order - TEST1.pdf';
const mail = (w: World, attachment_paths: string[]) => {
  w.tables.email_outbox!.push({ id: 'po1', tenant_id: 'T1', to_email: 'vendor@x.test', subject: 'PO', body_html: '<p>Hi</p>', status: 'approved', delivery_mode: 'direct', attachment_paths });
  return () => w.row('po1');
};

describe('emails with a PDF', () => {
  it('sends the file once, with its plain name, and three more runs send nothing', () => {
    const w = new World();
    w.storage.add(PDF);
    const row = mail(w, [PDF]);
    for (let n = 0; n < 4; n++) w.run('outboxTick');
    expect(w.legacySent).toEqual([{ to: 'vendor@x.test', subject: 'PO', files: ['Labels-Purchase order - TEST1.pdf'] }]);
    expect(row().status).toBe('sent');
  });
  it('does not send the email when its file cannot be read', () => {
    const w = new World();
    const row = mail(w, [PDF]);
    for (let n = 0; n < 3; n++) w.run('outboxTick');
    expect(w.legacySent).toHaveLength(0);
    expect(row().status).toBe('failed');
    expect(String(row().error)).toContain('Attachment could not be read (404)');
  });
  it.each(['T2/outgoing/0f0e/a.pdf', 'T1/inbox/0f0e/a.pdf', 'T1/outgoing/../a.pdf', 'T1/outgoing/a.pdf', 'T1/outgoing/x/y/a.pdf'])('refuses a path outside the outgoing folder of this business: %s', (path) => {
    const w = new World();
    w.storage.add(path);
    const row = mail(w, [path]);
    w.run('outboxTick');
    expect(w.legacySent).toHaveLength(0);
    expect(row().status).toBe('failed');
  });
  it('never sends twice when the database does not answer after the send', () => {
    const w = new World();
    w.storage.add(PDF);
    const row = mail(w, [PDF]);
    w.failPatch = (path) => path.includes('email_outbox');
    expect(() => w.run('outboxTick')).toThrow('injected failure');
    expect(() => w.run('outboxTick')).toThrow('injected failure');
    expect(w.legacySent).toHaveLength(1);
    expect(row().status).toBe('approved');
    w.failPatch = null;
    w.run('outboxTick');
    w.run('outboxTick');
    expect(w.legacySent).toHaveLength(1);
    expect(row().status).toBe('sent');
    expect(Object.keys(w.props).filter((k) => k.startsWith('SENT_'))).toHaveLength(0);
  });
  it('sends an email without files as before', () => {
    const w = new World();
    mail(w, []);
    w.run('outboxTick');
    expect(w.legacySent).toEqual([{ to: 'vendor@x.test', subject: 'PO' }]);
  });
  it('tells the app that this bridge can attach files, and an old one cannot', () => {
    const w = new World();
    w.run('outboxTick');
    const facts = () => bridgeFacts(w.tables.audit_log!.map((a) => ({ at: String(a.at), action: String(a.action), detail: a.detail })));
    expect(facts().attachments).toBe(true);
    expect(bridgeFacts([{ at: '2026-12-22T10:00:00Z', action: 'bridge_heartbeat', detail: { ok: true, version: 'drafts-2026-12-15.2' } }]).attachments).toBeUndefined();
  });
});
