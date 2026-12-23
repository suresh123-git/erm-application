import { useSyncExternalStore } from 'react';

/**
 * Service states the whole app shows as one banner (UFN-11), raised from API responses:
 * - overloaded / timeout / rate_limited: busy, the client retries
 * - tenant_moving: the workspace is moving to its own database (ENT-01)
 * - tenant_key_unavailable: the customer-managed key is disabled, files can't be read (ENT-02)
 * - maintenance: the API is unreachable or answers 502/503/504 without a code
 * - offline: the browser has no network
 */
export type ServiceState = 'busy' | 'moving' | 'key_unavailable' | 'maintenance' | 'offline';

const CODE_TO_STATE: Record<string, ServiceState> = {
  overloaded: 'busy',
  timeout: 'busy',
  rate_limited: 'busy',
  tenant_moving: 'moving',
  tenant_key_unavailable: 'key_unavailable',
};

let current: { state: ServiceState; retryAfter?: number; at: number } | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const serviceState = {
  get: () => current,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  raise(state: ServiceState, retryAfter?: number) {
    current = { state, retryAfter, at: Date.now() };
    emit();
  },
  /** A request succeeded: transient states clear. A disabled key stays until a file request works or it is dismissed. */
  clearTransient() {
    if (current && current.state !== 'key_unavailable') {
      current = null;
      emit();
    }
  },
  clear() {
    current = null;
    emit();
  },
  /** Records the state a failed response implies, if any. */
  fromResponse(status: number, code: string | undefined, retryAfter?: number) {
    const mapped = code ? CODE_TO_STATE[code] : undefined;
    if (mapped) this.raise(mapped, retryAfter);
    else if (status === 429) this.raise('busy', retryAfter);
    else if ((status === 502 || status === 503 || status === 504) && !code) this.raise('maintenance', retryAfter);
  },
};

export function useServiceState() {
  return useSyncExternalStore(serviceState.subscribe, serviceState.get, serviceState.get);
}

if (typeof window !== 'undefined') {
  window.addEventListener('offline', () => serviceState.raise('offline'));
  window.addEventListener('online', () => serviceState.get()?.state === 'offline' && serviceState.clear());
}
