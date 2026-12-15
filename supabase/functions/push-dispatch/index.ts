// Deno Edge Function. Sends Web Push for queued notifications.
//   Dispatch: POST with header x-push-secret (the Apps Script bridge). Body {"limit": 20}.
//   Test:     POST {"test": true} with the signed-in user's JWT. Sends to that user's own devices, once a minute.
// Deploy with --no-verify-jwt: this function checks one of the two credentials itself.
// Secrets (supabase secrets set): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, PUSH_HOOK_SECRET.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3';
import { constantTimeEqual, runDispatch, runTest, type DispatchDb, type PendingNotification, type PushSender, type PushSub } from '../../../packages/core/src/push.ts';

const need = (k: string): string => {
  const v = Deno.env.get(k);
  if (!v) throw new Error(`Missing secret ${k}`);
  return v;
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const SUB_COLUMNS = 'id,tenant_id,user_id,endpoint,p256dh,auth,prefs,revoked_at';

function makeDb(admin: ReturnType<typeof createClient>): DispatchDb {
  const check = (error: { message: string } | null) => { if (error) throw new Error(error.message); };
  return {
    async claim(limit) {
      const { data, error } = await admin.rpc('claim_notifications', { p_limit: limit });
      check(error);
      return (data ?? []) as PendingNotification[];
    },
    async subscriptionsForTenants(ids) {
      const { data, error } = await admin.from('push_subscriptions').select(SUB_COLUMNS).in('tenant_id', ids).is('revoked_at', null);
      check(error);
      return (data ?? []) as PushSub[];
    },
    async subscriptionsForUser(userId) {
      const { data, error } = await admin.from('push_subscriptions').select(SUB_COLUMNS).eq('user_id', userId).is('revoked_at', null);
      check(error);
      return (data ?? []) as PushSub[];
    },
    async markSent(ids, err) {
      const { error } = await admin.from('notifications').update({ sent_at: new Date().toISOString(), push_error: err }).in('id', ids);
      check(error);
    },
    async release(ids, err) {
      const { error } = await admin.from('notifications').update({ claimed_at: null, push_error: err }).in('id', ids);
      check(error);
    },
    async recordSub(id, result) {
      const now = new Date().toISOString();
      if (result === 'ok') {
        const { error } = await admin.from('push_subscriptions').update({ last_ok_at: now, fail_count: 0 }).eq('id', id);
        check(error);
      } else if (result === 'gone') {
        const { error } = await admin.from('push_subscriptions').update({ revoked_at: now }).eq('id', id);
        check(error);
      } else {
        const { data } = await admin.from('push_subscriptions').select('fail_count').eq('id', id).single();
        const { error } = await admin.from('push_subscriptions').update({ fail_count: ((data?.fail_count as number | undefined) ?? 0) + 1 }).eq('id', id);
        check(error);
      }
    },
    async insertTest(tenantId, dedupeKey) {
      const now = new Date().toISOString();
      const { data, error } = await admin.from('notifications')
        .upsert(
          { tenant_id: tenantId, kind: 'test', dedupe_key: dedupeKey, title: 'PressLoop test', body: 'Alerts are working on this device.', url: '/#settings', claimed_at: now, attempts: 1 },
          { onConflict: 'tenant_id,dedupe_key', ignoreDuplicates: true },
        )
        .select('id,tenant_id,kind,dedupe_key,title,body,url');
      check(error);
      return ((data ?? [])[0] as PendingNotification | undefined) ?? null;
    },
  };
}

const sender: PushSender = {
  async send(sub, body, opts) {
    try {
      const res = await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        body,
        { TTL: opts.ttl, urgency: opts.urgency },
      );
      return res.statusCode;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (typeof code === 'number') return code;
      throw e;
    }
  },
};

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'method' });
  try {
    const url = need('SUPABASE_URL');
    const admin = createClient(url, need('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
    webpush.setVapidDetails(need('VAPID_SUBJECT'), need('VAPID_PUBLIC_KEY'), need('VAPID_PRIVATE_KEY'));
    const db = makeDb(admin);

    const secret = req.headers.get('x-push-secret');
    if (secret) {
      if (!constantTimeEqual(secret, need('PUSH_HOOK_SECRET'))) return json(401, { error: 'unauthorized' });
      const body = (await req.json().catch(() => ({}))) as { limit?: unknown };
      const limit = typeof body.limit === 'number' && body.limit > 0 ? Math.min(Math.floor(body.limit), 100) : 20;
      return json(200, await runDispatch(db, sender, limit));
    }

    const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
    if (!token) return json(401, { error: 'unauthorized' });
    const { data, error } = await admin.auth.getUser(token);
    if (error || !data.user) return json(401, { error: 'unauthorized' });
    return json(200, await runTest(db, sender, data.user.id, new Date().toISOString()));
  } catch (e) {
    console.error('push-dispatch', (e as Error).message);
    return json(500, { error: 'internal' });
  }
});
