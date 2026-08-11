'use client';

/**
 * Every sound is synthesised with the Web Audio API — no mp3 files, no network,
 * no copyright worries. The whole game works offline once the page has loaded.
 *
 * Browsers block audio until a user gesture, so `unlockAudio()` must be called
 * from a real click. The projector screen does this behind its "Start" button.
 */

import type { SoundKind } from './types';

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let unlocked = false;

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (ctx) return ctx;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctor) return null;
  ctx = new Ctor();
  master = ctx.createGain();
  master.gain.value = 0.9;
  master.connect(ctx.destination);
  return ctx;
}

export function unlockAudio(): void {
  const c = getCtx();
  if (!c) return;
  if (c.state === 'suspended') void c.resume();
  // A silent blip satisfies the gesture requirement on iOS/Safari.
  const o = c.createOscillator();
  const g = c.createGain();
  g.gain.value = 0.0001;
  o.connect(g);
  g.connect(c.destination);
  o.start();
  o.stop(c.currentTime + 0.02);
  unlocked = true;
}

export function isAudioUnlocked(): boolean {
  return unlocked;
}

export function setVolume(v: number): void {
  if (master) master.gain.value = Math.max(0, Math.min(1, v));
}

/* ------------------------------------------------------------------ */
/* Building blocks                                                     */
/* ------------------------------------------------------------------ */

function tone(
  c: AudioContext,
  opts: {
    freq: number;
    type?: OscillatorType;
    start?: number;
    dur: number;
    gain?: number;
    /** Slide to this frequency across the note. */
    glideTo?: number;
    attack?: number;
  }
): void {
  const {
    freq,
    type = 'sine',
    start = 0,
    dur,
    gain = 0.3,
    glideTo,
    attack = 0.005,
  } = opts;
  const t0 = c.currentTime + start;
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (glideTo !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, glideTo), t0 + dur);
  }
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g);
  g.connect(master ?? c.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

function noiseBuffer(c: AudioContext, seconds: number): AudioBuffer {
  const len = Math.floor(c.sampleRate * seconds);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i += 1) data[i] = Math.random() * 2 - 1;
  return buf;
}

/** Crowd applause: filtered noise with a swelling, slightly ragged envelope. */
function applause(c: AudioContext, seconds = 2.6, level = 0.5): void {
  const t0 = c.currentTime;
  const src = c.createBufferSource();
  src.buffer = noiseBuffer(c, seconds);

  const bp = c.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 1600;
  bp.Q.value = 0.7;

  const hp = c.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 700;

  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(level, t0 + 0.18);
  g.gain.setValueAtTime(level, t0 + seconds * 0.55);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + seconds);

  src.connect(bp);
  bp.connect(hp);
  hp.connect(g);
  g.connect(master ?? c.destination);
  src.start(t0);
  src.stop(t0 + seconds);
}

/* ------------------------------------------------------------------ */
/* The game sounds                                                     */
/* ------------------------------------------------------------------ */

function playDing(c: AudioContext): void {
  // Bright two-note bell — the classic "that's on the board!" chime.
  tone(c, { freq: 1046.5, type: 'sine', dur: 0.75, gain: 0.35 });
  tone(c, { freq: 1568.0, type: 'sine', dur: 0.6, gain: 0.22, start: 0.01 });
  tone(c, { freq: 2093.0, type: 'sine', dur: 0.35, gain: 0.1, start: 0.02 });
}

function playBuzz(c: AudioContext): void {
  // Harsh, sagging buzzer. Two detuned saws through a lowpass.
  const t0 = c.currentTime;
  const lp = c.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.setValueAtTime(1200, t0);
  lp.frequency.exponentialRampToValueAtTime(400, t0 + 0.7);
  lp.Q.value = 4;

  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(0.45, t0 + 0.01);
  g.gain.setValueAtTime(0.45, t0 + 0.45);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.75);

  lp.connect(g);
  g.connect(master ?? c.destination);

  [92, 116].forEach((f, i) => {
    const osc = c.createOscillator();
    osc.type = i === 0 ? 'sawtooth' : 'square';
    osc.frequency.setValueAtTime(f, t0);
    osc.frequency.exponentialRampToValueAtTime(f * 0.82, t0 + 0.7);
    osc.connect(lp);
    osc.start(t0);
    osc.stop(t0 + 0.8);
  });
}

function playSpinTick(c: AudioContext): void {
  const t0 = c.currentTime;
  const src = c.createBufferSource();
  src.buffer = noiseBuffer(c, 0.04);
  const hp = c.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 2500;
  const g = c.createGain();
  g.gain.setValueAtTime(0.25, t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.04);
  src.connect(hp);
  hp.connect(g);
  g.connect(master ?? c.destination);
  src.start(t0);
  src.stop(t0 + 0.05);
}

function playSpinStop(c: AudioContext): void {
  // Rising "you're up!" flourish.
  [523.25, 659.25, 783.99].forEach((f, i) =>
    tone(c, { freq: f, type: 'triangle', dur: 0.28, gain: 0.3, start: i * 0.07 })
  );
}

function playComplete(c: AudioContext): void {
  // Board cleared — ascending major arpeggio plus a short cheer.
  [523.25, 659.25, 783.99, 1046.5].forEach((f, i) =>
    tone(c, { freq: f, type: 'triangle', dur: 0.45, gain: 0.3, start: i * 0.1 })
  );
  applause(c, 2.0, 0.35);
}

function playFanfare(c: AudioContext): void {
  const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5];
  notes.forEach((f, i) =>
    tone(c, { freq: f, type: 'square', dur: 0.5, gain: 0.22, start: i * 0.12 })
  );
  notes.forEach((f, i) =>
    tone(c, { freq: f / 2, type: 'triangle', dur: 0.55, gain: 0.18, start: i * 0.12 })
  );
  applause(c, 3.2, 0.55);
}

const PLAYERS: Record<SoundKind, (c: AudioContext) => void> = {
  ding: playDing,
  buzz: playBuzz,
  spin: playSpinTick,
  spinstop: playSpinStop,
  complete: playComplete,
  fanfare: playFanfare,
};

export function playSound(kind: SoundKind): void {
  const c = getCtx();
  if (!c) return;
  if (c.state === 'suspended') void c.resume();
  const fn = PLAYERS[kind];
  if (fn) {
    try {
      fn(c);
    } catch {
      /* a failed sound must never break the game */
    }
  }
}
