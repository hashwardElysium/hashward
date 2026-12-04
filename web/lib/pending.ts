"use client";
// Public parameters of actions that were signed with a one-time key but are not mined yet, kept in
// localStorage so the exact same signed message can be sent again. Never holds a secret.
const PREFIX = "pq:pending:";

export function loadPending<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(PREFIX + key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}
export function savePending<T>(key: string, value: T) {
  window.localStorage.setItem(PREFIX + key, JSON.stringify(value));
}
export function clearPending(key: string) {
  try {
    window.localStorage.removeItem(PREFIX + key);
  } catch {}
}
