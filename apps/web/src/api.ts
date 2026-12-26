import { useEffect, useRef, useState } from 'react';
import { applyEvent, type GameEvent, type Snapshot } from '@campaign-forge/core';

const KEY = 'campaign-forge-token';
export const getToken = () => localStorage.getItem(KEY);
export const setToken = (t: string | null) => (t ? localStorage.setItem(KEY, t) : localStorage.removeItem(KEY));

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data as T;
}

/**
 * Loads a campaign and keeps it current. Events that arrive while the catch-up request is in
 * flight are buffered, so nothing between the snapshot and the socket opening is lost.
 */
export function useCampaign(id: string) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [lastEvent, setLastEvent] = useState<GameEvent | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    let closed = false;
    let ws: WebSocket | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const apply = (events: GameEvent[]) => {
      if (!events.length) return;
      seq.current = Math.max(seq.current, events[events.length - 1]!.seq);
      setSnap((s) => (s ? events.reduce(applyEvent, s) : s));
      setLastEvent(events[events.length - 1]!);
    };
    const connect = async () => {
      try {
        const s = await api<Snapshot>('GET', `/campaigns/${id}`);
        if (closed) return;
        seq.current = s.lastSeq;
        setSnap(s);
        setError(null);
      } catch (err) {
        if (!closed) setError((err as Error).message);
        return;
      }
      let buffer: GameEvent[] | null = [];
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/campaigns/${id}/ws`);
      ws.onopen = () => ws!.send(JSON.stringify({ token: getToken() }));
      ws.onmessage = async (m) => {
        const e = JSON.parse(m.data);
        if (e.type === 'ready') {
          const missed = await api<GameEvent[]>('GET', `/campaigns/${id}/events?after=${seq.current}&limit=500`).catch(() => []);
          if (closed) return;
          apply([...missed, ...(buffer ?? [])].sort((a, b) => a.seq - b.seq));
          buffer = null;
          setLive(true);
        } else if (e.type?.startsWith('member.')) {
          // A role change alters what this client may see, so start again from a fresh snapshot.
          ws!.close();
        } else if (buffer) buffer.push(e);
        else apply([e]);
      };
      ws.onclose = () => {
        setLive(false);
        if (!closed) retry = setTimeout(connect, 1500);
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      ws?.close();
    };
  }, [id]);

  return { snap, error, live, lastEvent };
}
