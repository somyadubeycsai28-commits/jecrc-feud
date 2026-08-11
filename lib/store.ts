'use client';

/**
 * Two-window state sync.
 *
 * The projector shows the clean board; the tech team drives a hidden control
 * panel in a second window. Both run the same origin, so localStorage is the
 * source of truth and a BroadcastChannel delivers instant updates. The
 * `storage` event is kept as a fallback for browsers without BroadcastChannel.
 *
 * Every write bumps `rev`. A receiver applies a payload only when its rev is
 * strictly newer, which prevents echo loops and out-of-order delivery.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { defaultState, type GameState, type SoundKind } from './types';

/**
 * DO NOT RENAME THESE.
 *
 * The app was renamed to JECRC FORTUNE, but these keys deliberately keep the
 * old name. They are the address of the operator's saved questions and audience
 * list in this browser — changing them silently orphans everything already
 * entered, which would be discovered on event night. They are internal and
 * never shown to anyone.
 */
const STORAGE_KEY = 'jecrc-feud:state:v1';
const CHANNEL_NAME = 'jecrc-feud';

let channel: BroadcastChannel | null = null;

function getChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined') return null;
  if (typeof BroadcastChannel === 'undefined') return null;
  if (!channel) {
    try {
      channel = new BroadcastChannel(CHANNEL_NAME);
    } catch {
      channel = null;
    }
  }
  return channel;
}

/** Fills in anything a older/hand-edited payload is missing. */
function normalise(raw: unknown): GameState {
  const base = defaultState();
  if (!raw || typeof raw !== 'object') return base;
  const s = raw as Partial<GameState>;
  return {
    ...base,
    ...s,
    settings: {
      ...base.settings,
      ...(s.settings ?? {}),
      special: { ...base.settings.special, ...(s.settings?.special ?? {}) },
    },
    spotlight: { ...base.spotlight, ...(s.spotlight ?? {}) },
    sound: { ...base.sound, ...(s.sound ?? {}) },
    questions: Array.isArray(s.questions) ? s.questions : [],
    audience: Array.isArray(s.audience) ? s.audience : [],
    creditedBy:
      s.creditedBy && typeof s.creditedBy === 'object' ? s.creditedBy : {},
    announcing: typeof s.announcing === 'boolean' ? s.announcing : false,
    mode: s.mode === 'solo' ? 'solo' : 'audience',
    teams: Array.isArray(s.teams) ? s.teams : [],
    autoAward: typeof s.autoAward === 'boolean' ? s.autoAward : true,
    rev: typeof s.rev === 'number' ? s.rev : 0,
  };
}

/* ------------------------------------------------------------------ */
/* Storage health                                                      */
/* ------------------------------------------------------------------ */

let storageBroken = false;
const healthListeners = new Set<(ok: boolean) => void>();

function setStorageBroken(broken: boolean) {
  if (storageBroken === broken) return;
  storageBroken = broken;
  healthListeners.forEach((fn) => fn(!broken));
}

/** Write-and-read-back probe. Run on mount so the warning appears BEFORE work is typed. */
export function probeStorage(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const k = '__jecrc_feud_probe__';
    window.localStorage.setItem(k, '1');
    const ok = window.localStorage.getItem(k) === '1';
    window.localStorage.removeItem(k);
    setStorageBroken(!ok);
    return ok;
  } catch {
    setStorageBroken(true);
    return false;
  }
}

/**
 * Subscribe to storage health. Returns false when this browser is silently
 * refusing to persist — private mode, a full quota, or blocked site data.
 */
export function useStorageHealth(): boolean {
  const [ok, setOk] = useState(true);
  useEffect(() => {
    setOk(probeStorage());
    const fn = (next: boolean) => setOk(next);
    healthListeners.add(fn);
    return () => {
      healthListeners.delete(fn);
    };
  }, []);
  return ok;
}

export function readState(): GameState {
  if (typeof window === 'undefined') return defaultState();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    return normalise(JSON.parse(raw));
  } catch {
    return defaultState();
  }
}

/** Returns false when the write did not persist, so callers can warn loudly. */
function writeState(next: GameState): boolean {
  if (typeof window === 'undefined') return true;
  let persisted = true;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    setStorageBroken(false);
  } catch {
    // Quota exceeded, private mode, or site data blocked. The in-memory state
    // still drives this window, but nothing will survive a refresh — and the
    // operator has to be told, not reassured with a "Saved." toast.
    persisted = false;
    setStorageBroken(true);
  }
  const ch = getChannel();
  if (ch) {
    try {
      ch.postMessage(next);
    } catch {
      /* structured clone failure would mean corrupt state; ignore */
    }
  }
  return persisted;
}

/**
 * Subscribe to the shared game state.
 *
 * Returns `null` until the browser has hydrated, so callers must render a
 * placeholder on the first pass — this is what keeps SSR markup and client
 * markup identical and avoids React hydration errors.
 */
export function useGame() {
  const [state, setState] = useState<GameState | null>(null);
  const revRef = useRef(-1);

  const apply = useCallback((next: GameState) => {
    if (next.rev <= revRef.current) return;
    revRef.current = next.rev;
    setState(next);
  }, []);

  useEffect(() => {
    const initial = readState();
    revRef.current = initial.rev;
    setState(initial);

    const ch = getChannel();
    const onMessage = (e: MessageEvent) => apply(normalise(e.data));
    ch?.addEventListener('message', onMessage);

    const onStorage = (e: StorageEvent) => {
      if (e.key !== STORAGE_KEY || !e.newValue) return;
      try {
        apply(normalise(JSON.parse(e.newValue)));
      } catch {
        /* ignore malformed payloads */
      }
    };
    window.addEventListener('storage', onStorage);

    return () => {
      ch?.removeEventListener('message', onMessage);
      window.removeEventListener('storage', onStorage);
    };
  }, [apply]);

  /**
   * Apply a change and publish it to the other window.
   * The updater always receives the freshest state read back from storage,
   * so two windows editing different things cannot clobber each other.
   */
  const update = useCallback(
    (updater: (draft: GameState) => GameState | void) => {
      const latest = readState();
      const base: GameState =
        latest.rev >= revRef.current ? latest : (state ?? latest);
      const draft: GameState = JSON.parse(JSON.stringify(base));
      const result = updater(draft);
      const next = (result ?? draft) as GameState;
      next.rev = Math.max(base.rev, revRef.current) + 1;
      revRef.current = next.rev;
      setState(next);
      writeState(next);
      return next;
    },
    [state]
  );

  /** Fire a sound on every listening window (the projector has the speakers). */
  const fire = useCallback(
    (kind: SoundKind) => {
      update((d) => {
        d.sound = { n: d.sound.n + 1, kind };
      });
    },
    [update]
  );

  const replace = useCallback(
    (next: GameState) => {
      update(() => next);
    },
    [update]
  );

  return { state, update, fire, replace };
}

/** Wipe everything back to a fresh game (questions and audience included). */
export function hardReset(): GameState {
  const fresh = defaultState();
  fresh.rev = readState().rev + 1;
  writeState(fresh);
  return fresh;
}

export { STORAGE_KEY };
