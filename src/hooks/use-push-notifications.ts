import { useState, useEffect, useCallback } from 'react';
import { API_BASE } from '@/lib/api-client';


function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

const KNOWN_PUSH_ROLES = new Set([
  'customer',
  'staff',
  'staff-kitchen',
  'staff-cashier',
  'staff-waiter',
  'owner',
  'manager',
  'supervisor',
  'admin',
  'waiter',
  'kitchen',
  'bep',
  'barista',
  'chef',
  'cashier',
  'shipper',
  'rider',
]);

export function usePushNotifications(defaultToken?: string) {
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>('default');
  const [isSubscribed, setIsSubscribed] = useState(false);
  const [subscribing, setSubscribing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!('Notification' in window)) {
      setPermission('unsupported');
      return;
    }
    setPermission(Notification.permission);

    // Check if already subscribed
    if ('serviceWorker' in navigator && 'PushManager' in window) {
      navigator.serviceWorker.ready
      .then((reg) => reg.pushManager.getSubscription())
      .then((sub) => setIsSubscribed(!!sub))
      .catch(() => {});
    }
  }, []);

  const subscribe = useCallback(async (customerId?: string, role: string = 'customer', token?: string) => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      setError('Trinh duyet khong ho tro thong bao');
      return false;
    }

    setSubscribing(true);
    setError(null);

    try {
      // Request permission
      const perm = await Notification.requestPermission();
      setPermission(perm);
      if (perm !== 'granted') {
        setError('Ban da tu choi nhan thong bao');
        setSubscribing(false);
        return false;
      }

      // Get VAPID public key
      const keyRes = await fetch(`${API_BASE}/api/push/public-key`);
      const keyData = await keyRes.json();
      if (!keyData.success || !keyData.publicKey) {
        setError('He thong thong bao chua duoc cau hinh');
        setSubscribing(false);
        return false;
      }

      // Ensure unified /sw.js is registered (avoids split-brain if an older SW was controlling)
      if (
        !navigator.serviceWorker.controller ||
        !navigator.serviceWorker.controller.scriptURL.endsWith('/sw.js')
      ) {
        await navigator.serviceWorker.register('/sw.js');
      }
      const reg = await navigator.serviceWorker.ready;

      // Subscribe
      const subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(keyData.publicKey) as unknown as BufferSource,
      });

      const isRoleAsFirstArg = Boolean(customerId && KNOWN_PUSH_ROLES.has(customerId) && role === 'customer');
      const resolvedCustomerId = isRoleAsFirstArg ? undefined : (customerId || undefined);
      const resolvedRole = isRoleAsFirstArg ? customerId! : (role || 'customer');
      const authToken = token || defaultToken || (typeof localStorage !== 'undefined' ? localStorage.getItem('aura_auth_token') : null);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (authToken) headers.Authorization = `Bearer ${authToken}`;

      // Send to backend (omit customer_id when unauthenticated guest rather than sending null)
      const subData = subscription.toJSON();
      const subscribePayload: Record<string, unknown> = {
        endpoint: subData.endpoint,
        auth_key: subData.keys?.auth || '',
        p256dh_key: subData.keys?.p256dh || '',
        user_agent: navigator.userAgent,
        role: resolvedRole,
      };
      if (resolvedCustomerId) {
        subscribePayload.customer_id = resolvedCustomerId;
      }
      const subscribeRes = await fetch(`${API_BASE}/api/push/subscribe`, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify(subscribePayload),
      });

      const result = await subscribeRes.json().catch(() => ({ success: false, error: 'Khong the dang ky thong bao' }));
      if (subscribeRes.ok && result.success) {
        setIsSubscribed(true);
        setSubscribing(false);
        return true;
      } else {
        setError(
          subscribeRes.status === 401
            ? 'Vui long dang nhap de dang ky thong bao'
            : (result.error || 'Khong the dang ky thong bao')
        );
        setSubscribing(false);
        return false;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Loi dang ky thong bao');
      setSubscribing(false);
      return false;
    }
  }, [defaultToken]);

  const unsubscribe = useCallback(async (tokenOrEvent?: string | unknown) => {
    try {
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.getSubscription();
        if (sub) {
          const subData = sub.toJSON();
          await sub.unsubscribe();

          const explicitToken = typeof tokenOrEvent === 'string' ? tokenOrEvent : undefined;
          const authToken = explicitToken || defaultToken || (typeof localStorage !== 'undefined' ? localStorage.getItem('aura_auth_token') : null);
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (authToken) headers.Authorization = `Bearer ${authToken}`;

          // Notify backend with auth_key so guests and operational staff pass ownership check
          await fetch(`${API_BASE}/api/push/unsubscribe`, {
            method: 'POST',
            credentials: 'include',
            headers,
            body: JSON.stringify({
              endpoint: subData.endpoint,
              auth_key: subData.keys?.auth || '',
            }),
          });
        }
      }
      setIsSubscribed(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Loi huy dang ky');
    }
  }, [defaultToken]);

  return {
    permission,
    isSubscribed,
    subscribing,
    error,
    subscribe,
    unsubscribe,
    supported: permission !== 'unsupported',
  };
}
