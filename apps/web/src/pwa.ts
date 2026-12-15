import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { classifyPushSupport, installCardDismissed, normalizePrefs, type NotifyPrefs, type PushSupport, type TestResult } from '@pressloop/core';

const vapidKey = import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined;
const OPT_IN = 'pl-push-optin';
const DISMISSED = 'pl-install-dismissed-at';

export type Platform = 'android' | 'ios' | 'desktop' | 'other';
export type EnableResult = 'granted' | 'denied' | 'unsupported' | 'unconfigured' | 'error';
export type TestOutcome = TestResult['status'] | 'demo' | 'error';

// ---------- install ----------

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: InstallPromptEvent | null = null;
let installedFlag = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e as InstallPromptEvent; notify(); });
addEventListener('appinstalled', () => { deferred = null; installedFlag = true; notify(); });

export const isStandalone = (): boolean =>
  installedFlag || matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

export function platform(): Platform {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  return /Windows|Macintosh|Linux|CrOS/.test(ua) ? 'desktop' : 'other';
}

export function pushSupport(): PushSupport {
  return classifyPushSupport({
    ua: navigator.userAgent,
    standalone: isStandalone(),
    hasPushApi: 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window,
    maxTouchPoints: navigator.maxTouchPoints,
  });
}

export const notificationPermission = (): NotificationPermission | 'unsupported' => ('Notification' in window ? Notification.permission : 'unsupported');

export function useInstall() {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    const mq = matchMedia('(display-mode: standalone)');
    mq.addEventListener('change', l);
    return () => { listeners.delete(l); mq.removeEventListener('change', l); };
  }, []);
  return {
    installed: isStandalone(),
    platform: platform(),
    canPrompt: deferred !== null,
    async prompt() {
      if (!deferred) return;
      const ev = deferred;
      deferred = null;
      await ev.prompt();
      await ev.userChoice;
      notify();
    },
  };
}

export const installCardHidden = (): boolean => installCardDismissed(localStorage.getItem(DISMISSED), Date.now());
export const dismissInstallCard = () => localStorage.setItem(DISMISSED, String(Date.now()));

// ---------- push subscription ----------

const toBytes = (b64url: string): Uint8Array<ArrayBuffer> => {
  const pad = '='.repeat((4 - (b64url.length % 4)) % 4);
  const raw = atob((b64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
};

const sameKey = (sub: PushSubscription, key: string): boolean => {
  const have = sub.options.applicationServerKey;
  if (!have) return false;
  const a = new Uint8Array(have);
  const b = toBytes(key);
  return a.length === b.length && a.every((v, i) => v === b[i]);
};

async function currentSubscription(): Promise<PushSubscription | null> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ? reg.pushManager.getSubscription() : null;
}

async function tenantOf(db: SupabaseClient): Promise<string> {
  const { data, error } = await db.from('tenant_members').select('tenant_id').limit(1);
  if (error) throw new Error(error.message);
  const id = data?.[0]?.tenant_id as string | undefined;
  if (!id) throw new Error('Your login is not linked to a business yet.');
  return id;
}

/** Saves this device's subscription. Prefs are left alone so a refresh never resets the owner's switches. */
async function saveSubscription(db: SupabaseClient, sub: PushSubscription): Promise<void> {
  const json = sub.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) throw new Error('The browser gave an incomplete subscription.');
  const { data: u } = await db.auth.getUser();
  if (!u.user) throw new Error('Sign in first.');
  const { error } = await db.from('push_subscriptions').upsert({
    tenant_id: await tenantOf(db),
    user_id: u.user.id,
    endpoint: json.endpoint,
    p256dh: json.keys.p256dh,
    auth: json.keys.auth,
    vapid_key_id: (vapidKey ?? '').slice(0, 8),
    platform: platform(),
    user_agent: navigator.userAgent.slice(0, 200),
    last_seen_at: new Date().toISOString(),
    revoked_at: null,
  }, { onConflict: 'tenant_id,endpoint' });
  if (error) throw new Error(error.message);
}

/** Must be called straight from a tap: iOS only shows the permission prompt for a user gesture. */
export async function subscribePush(db: SupabaseClient): Promise<EnableResult> {
  if (pushSupport() !== 'ok') return 'unsupported';
  if (!vapidKey) return 'unconfigured';
  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') return 'denied';
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub, vapidKey)) { await sub.unsubscribe(); sub = null; }
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(vapidKey) });
    await saveSubscription(db, sub);
    localStorage.setItem(OPT_IN, '1');
    return 'granted';
  } catch (e) {
    console.warn('subscribePush', e);
    return 'error';
  }
}

/** Runs on app start: keeps last_seen_at fresh and repairs a subscription the browser dropped or a rotated key. */
export async function refreshSubscription(db: SupabaseClient): Promise<void> {
  if (!vapidKey || localStorage.getItem(OPT_IN) !== '1' || notificationPermission() !== 'granted' || pushSupport() !== 'ok') return;
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub, vapidKey)) { await sub.unsubscribe(); sub = null; }
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(vapidKey) });
    await saveSubscription(db, sub);
  } catch (e) {
    console.warn('refreshSubscription', e);
  }
}

export async function unsubscribePush(db: SupabaseClient): Promise<void> {
  localStorage.removeItem(OPT_IN);
  const sub = await currentSubscription();
  if (!sub) return;
  const { error } = await db.from('push_subscriptions').update({ revoked_at: new Date().toISOString() }).eq('endpoint', sub.endpoint);
  if (error) throw new Error(error.message);
  await sub.unsubscribe();
}

// ---------- what the Settings screen talks to ----------

export interface PushDevice { subscribed: boolean; prefs: NotifyPrefs }

export interface PushApi {
  load(): Promise<PushDevice>;
  enable(): Promise<EnableResult>;
  disable(): Promise<void>;
  setPrefs(p: NotifyPrefs): Promise<void>;
  test(): Promise<TestOutcome>;
}

export function createLivePush(db: SupabaseClient): PushApi {
  return {
    async load() {
      const sub = await currentSubscription();
      if (!sub) return { subscribed: false, prefs: normalizePrefs(null) };
      const { data } = await db.from('push_subscriptions').select('prefs,revoked_at').eq('endpoint', sub.endpoint).maybeSingle();
      return { subscribed: !!data && !data.revoked_at, prefs: normalizePrefs(data?.prefs) };
    },
    enable: () => subscribePush(db),
    disable: () => unsubscribePush(db),
    async setPrefs(p) {
      const sub = await currentSubscription();
      if (!sub) throw new Error('Turn on alerts on this device first.');
      const { error } = await db.from('push_subscriptions').update({ prefs: p }).eq('endpoint', sub.endpoint);
      if (error) throw new Error(error.message);
    },
    async test() {
      const { data, error } = await db.functions.invoke('push-dispatch', { body: { test: true } });
      if (error) return 'error';
      const status = (data as { status?: string } | null)?.status;
      return status === 'sent' || status === 'failed' || status === 'rate_limited' || status === 'no_subscription' ? status : 'error';
    },
  };
}

/** Demo mode keeps the switches in memory and sends nothing. */
export function createDemoPush(): PushApi {
  let state: PushDevice = { subscribed: false, prefs: normalizePrefs(null) };
  return {
    load: async () => state,
    enable: async () => { state = { ...state, subscribed: true }; return 'granted'; },
    disable: async () => { state = { ...state, subscribed: false }; },
    setPrefs: async (p) => { state = { ...state, prefs: p }; },
    test: async () => 'demo',
  };
}
