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

/** Uploads an image file to a campaign and returns the address to use for it. */
export async function uploadImage(base: string, file: File): Promise<string> {
  const res = await fetch(`/api${base}/assets`, {
    method: 'POST', body: file,
    headers: { 'Content-Type': file.type.startsWith('image/') ? file.type : 'image/png', Authorization: `Bearer ${getToken()}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(res.status === 413 ? 'That image is larger than 8 MB' : data.error ?? `Upload failed (${res.status})`);
  return data.url;
}

/** Uploads an audio file to a campaign and returns its id, for making a track from. */
export async function uploadAudio(base: string, file: File): Promise<string> {
  if (file.size > 25 * 1024 * 1024) throw new Error(`"${file.name}" is larger than 25 MB`);
  const res = await fetch(`/api${base}/assets`, {
    method: 'POST', body: file,
    headers: { 'Content-Type': file.type.startsWith('audio/') ? file.type : 'audio/mpeg', Authorization: `Bearer ${getToken()}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(res.status === 413 ? `"${file.name}" is larger than 25 MB` : data.error ?? `Upload failed (${res.status})`);
  return data.id;
}

/**
 * Things that happen and are gone, such as a sound effect, cannot be read back from the snapshot.
 * Listeners here are told about each event as it arrives live (not ones caught up on after a reconnect).
 */
const liveListeners = new Set<(e: GameEvent) => void>();
export function onLiveEvent(fn: (e: GameEvent) => void) {
  liveListeners.add(fn);
  return () => void liveListeners.delete(fn);
}

/**
 * Loads a campaign and keeps it current. Events that arrive while the catch-up request is in
 * flight are buffered, so nothing between the snapshot and the socket opening is lost.
 */
/** Follows a campaign live. `as` "player" asks for what the players see, which only a game master needs to ask. */
export function useCampaign(id: string, as?: 'player') {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [lastEvent, setLastEvent] = useState<GameEvent | null>(null);
  const [online, setOnline] = useState<string[]>([]);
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
        const s = await api<Snapshot>('GET', `/campaigns/${id}${as ? `?as=${as}` : ''}`);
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
      ws.onopen = () => ws!.send(JSON.stringify({ token: getToken(), as }));
      ws.onmessage = async (m) => {
        const e = JSON.parse(m.data);
        if (e.type === 'presence') return setOnline(e.online);
        if (e.type === 'ready') {
          const missed = await api<GameEvent[]>('GET', `/campaigns/${id}/events?after=${seq.current}&limit=500${as ? `&as=${as}` : ''}`).catch(() => []);
          if (closed) return;
          apply([...missed, ...(buffer ?? [])].sort((a, b) => a.seq - b.seq));
          buffer = null;
          setLive(true);
        } else if (e.type?.startsWith('member.') || e.type?.startsWith('history.')) {
          // A role change alters what this client may see, and an undo rewinds things it may not
          // have been told about, so start again from a fresh snapshot.
          ws!.close();
        } else if (buffer) buffer.push(e);
        else {
          apply([e]);
          liveListeners.forEach((fn) => fn(e));
        }
      };
      ws.onclose = () => {
        setLive(false);
        setOnline([]);
        if (!closed) retry = setTimeout(connect, 1500);
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      ws?.close();
    };
  }, [id, as]);

  return { snap, error, live, lastEvent, online };
}
