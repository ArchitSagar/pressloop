// Deno Edge Function. Sends Web Push for queued notifications.
//   Dispatch: POST with header x-push-secret (the Apps Script bridge). Body {"limit": 20}.
//   Test:     POST {"test": true} with the signed-in user's JWT. Sends to that user's own devices, once a minute.
// Deploy with --no-verify-jwt: this function checks one of the two credentials itself.
// Secrets (supabase secrets set): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, PUSH_HOOK_SECRET (at least 32 bytes), APP_ORIGIN.
// APP_ORIGIN is the web app's origin, for example https://pressloop.example.workers.dev. Only that origin may call the test button.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3';
import { corsHeaders } from '../../../packages/core/src/cors.ts';
import { isStrongSecret, runDispatch, runTest, secretMatches, type DispatchDb, type PendingNotification, type PushSender, type PushSub } from '../../../packages/core/src/push.ts';

const need = (k: string): string => {
  const v = Deno.env.get(k);
  if (!v) throw new Error(`Missing secret ${k}`);
  return v;
};

const json = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra } });

function makeDb(admin: ReturnType<typeof createClient>): DispatchDb {
  const check = (error: { message: string } | null) => { if (error) throw new Error(error.message); };
  return {
    async claim(limit) {
      const { data, error } = await admin.rpc('claim_notifications', { p_limit: limit });
      check(error);
      return (data ?? []) as PendingNotification[];
    },
    async subscriptionsForTenants(ids) {
      const { data, error } = await admin.rpc('push_targets_for_tenants', { p_tenant_ids: ids });
      check(error);
      return (data ?? []) as PushSub[];
    },
    async subscriptionsForUser(userId) {
      const { data, error } = await admin.rpc('push_targets_for_user', { p_user_id: userId });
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
        { TTL: opts.ttl, urgency: opts.urgency, timeout: 10_000 },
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
  const cors = corsHeaders(req.headers.get('origin'), Deno.env.get('APP_ORIGIN') ?? '') ?? {};
  if (req.method === 'OPTIONS') return new Response(null, { status: Object.keys(cors).length ? 204 : 403, headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'method' }, cors);
  try {
    // The bridge's secret is checked before anything else is read. A header that is present but empty is a failed login,
    // not a reason to fall through to the other credential.
    const secret = req.headers.get('x-push-secret');
    if (secret !== null && secret.length === 0) return json(401, { error: 'unauthorized' }, cors);
    const hookSecret = Deno.env.get('PUSH_HOOK_SECRET');
    if (secret !== null) {
      if (!isStrongSecret(hookSecret)) {
        console.error('push-dispatch: PUSH_HOOK_SECRET is missing or shorter than 32 bytes');
        return json(500, { error: 'internal' }, cors);
      }
      if (!(await secretMatches(secret, hookSecret))) return json(401, { error: 'unauthorized' }, cors);
    }

    const admin = createClient(need('SUPABASE_URL'), need('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
    webpush.setVapidDetails(need('VAPID_SUBJECT'), need('VAPID_PUBLIC_KEY'), need('VAPID_PRIVATE_KEY'));
    const db = makeDb(admin);

    if (secret !== null) {
      const body = (await req.json().catch(() => ({}))) as { limit?: unknown };
      const limit = typeof body.limit === 'number' && body.limit > 0 ? Math.min(Math.floor(body.limit), 100) : 20;
      return json(200, await runDispatch(db, sender, limit), cors);
    }

    const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
    if (!token) return json(401, { error: 'unauthorized' }, cors);
    const { data, error } = await admin.auth.getUser(token);
    if (error || !data.user) return json(401, { error: 'unauthorized' }, cors);
    return json(200, await runTest(db, sender, data.user.id, new Date().toISOString()), cors);
  } catch (e) {
    console.error('push-dispatch', (e as Error).message);
    return json(500, { error: 'internal' }, cors);
  }
});
