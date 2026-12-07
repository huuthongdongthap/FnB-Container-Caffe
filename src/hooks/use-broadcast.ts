/**
 * use-broadcast — Broadcast messaging hook
 * Fetches segments and sends broadcast messages.
 */

import { useQuery, useMutation } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api-client';
import { useClientSessionScope } from '@/lib/client-session';

export interface Segment {
  id: string;
  name: string;
  count: number;
}

export interface BroadcastPayload {
  segment: string;
  channel: 'zns' | 'sms' | 'email' | 'all';
  title: string;
  message: string;
  promo_code?: string;
  discount?: string;
  expires_at?: string;
  idempotency_key?: string;
}

export interface BroadcastResult {
  success: boolean;
  sent_count?: number;
  failed_count?: number;
  total?: number;
  queued?: number;
  truncated?: boolean;
  pending?: boolean;
  idempotent_replay?: boolean;
  channels?: string[];
  skipped?: Record<string, string>;
}

/**
 * Fetch all customer segments with counts.
 */
export function useSegments(enabled = true) {
  const session = useClientSessionScope();
  return useQuery<Segment[]>({
    queryKey: ['broadcast-segments', session.tenantId, session.userScope],
    queryFn: () =>
      apiFetch<{ data: Segment[] }>('/api/customers/segments').then((r) => r.data),
    staleTime: 60_000,
    enabled,
  });
}

/**
 * Send a broadcast message to a segment.
 */
export function useSendBroadcast() {
  return useMutation<BroadcastResult, Error, BroadcastPayload>({
    mutationFn: (payload: BroadcastPayload) => {
      const headers: Record<string, string> = {};
      if (payload.idempotency_key?.trim()) {
        headers['Idempotency-Key'] = payload.idempotency_key.trim();
      }
      return apiFetch<BroadcastResult>('/api/broadcast/send', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
    },
  });
}
