'use client';

/**
 * The hidden operator panel. Only the tech team sees this, on the laptop, while
 * the projector runs /board.
 *
 * Two things drive every decision in here:
 *  - Speed. Every action is one click, and the eight answers plus the strike are
 *    also on the keyboard.
 *  - No ambiguity. The panel always states who the points are about to go to,
 *    which question is live, and what the audience is currently seeing.
 *
 * Scoring credit is tracked locally (answerId -> playerId) so that un-revealing
 * an answer can hand the points back to the exact person who earned them. That
 * mapping deliberately lives in this window only: it is show-time undo, not
 * game state worth syncing.
 */

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useGame } from '@/lib/store';
import { playSound, setVolume, unlockAudio } from '@/lib/sound';
import {
  ANSWERS_PER_QUESTION,
  MAX_STRIKES,
  activeRounds,
  boardTotal,
  clearQuestionBoard,
  currentQuestion,
  isBoardComplete,
  leaderboard,
  playerById,
  questionsInRound,
  type Answer,
  type GameState,
  type Phase,
} from '@/lib/types';

const PHASES: { id: Phase; label: string }[] = [
  { id: 'title', label: 'Title' },
  { id: 'question', label: 'Question' },
  { id: 'roundbreak', label: 'Round break' },
  { id: 'leaderboard', label: 'Leaderboard' },
  { id: 'winner', label: 'Winner' },
];

const STRIKE_SLOTS = Array.from({ length: MAX_STRIKES }, (_, i) => `strike-${i}`);

const SPIN_MS = 2200;

/**
 * Make a question live and wipe everything that belonged to the previous one,
 * so a re-run of the same deck always starts from a clean board.
 */
function loadQuestion(draft: GameState, questionId: string): void {
  const q = draft.questions.find((x) => x.id === questionId);
  // Clear the board we are LEAVING and the one we are arriving at, refunding
  // any points that were credited. Blindly un-revealing left the points on the
  // scoreboard while the tile went dark, so the same answer could be paid twice.
  if (draft.currentQuestionId) clearQuestionBoard(draft, draft.currentQuestionId);
  clearQuestionBoard(draft, questionId);
  draft.currentQuestionId = questionId;
  draft.strikes = 0;
  draft.spotlight = { playerId: null, spinning: false, n: draft.spotlight.n + 1 };
  if (q) draft.currentRound = q.round;
}

export default function ControlPage() {
  const { state, update, fire } = useGame();

  /** People already put on the spot this session; we prefer everyone else. */
  const pickedRef = useRef<Set<string>>(new Set());
  const [, bumpPicked] = useState(0);
  const spinTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Raw text of a score box while it is being typed, so backspace works. */
  const [scoreDraft, setScoreDraft] = useState<Record<string, string>>({});

  /* ---------------------------------------------------------------- */
  /* Audio                                                             */
  /* ---------------------------------------------------------------- */

  // Browsers need a real gesture before any sound will play.
  useEffect(() => {
    const onDown = () => {
      unlockAudio();
      window.removeEventListener('pointerdown', onDown);
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, []);

  // Cue monitoring, OFF by default. Both windows usually share one set of
  // speakers, so playing here too made every ding and buzzer fire twice —
  // audibly doubled to the whole hall. Turn on only when the laptop has its own
  // output (headphones) and you want to hear cues without the projector.
  const [monitorCues, setMonitorCues] = useState(false);
  const lastSoundRef = useRef<number | null>(null);
  useEffect(() => {
    if (!state) return;
    if (lastSoundRef.current === null) {
      lastSoundRef.current = state.sound.n;
      return;
    }
    if (state.sound.n > lastSoundRef.current) {
      lastSoundRef.current = state.sound.n;
      if (monitorCues) {
        setVolume(0.2);
        playSound(state.sound.kind);
      }
    }
  }, [state, monitorCues]);

  useEffect(
    () => () => {
      if (spinTimerRef.current) clearTimeout(spinTimerRef.current);
    },
    []
  );

  /* ---------------------------------------------------------------- */
  /* Actions                                                           */
  /* ---------------------------------------------------------------- */

  const q = state ? currentQuestion(state) : null;
  const spotlitId =
    state && !state.spotlight.spinning ? state.spotlight.playerId : null;

  function setPhase(p: Phase): void {
    update((d) => {
      d.phase = p;
    });
  }

  function revealSlot(index: number): void {
    if (!state || !q) return;
    const a = q.answers[index];
    if (!a || !a.text.trim() || a.revealed) return;

    const creditTo = spotlitId;
    // Revealing with nobody on the spot pays nobody, and the only way to undo it
    // is flipping the tile back down in front of the hall. Ask first.
    if (!creditTo && state.audience.length > 0) {
      const ok = window.confirm(
        `Nobody is on the spot, so these ${a.points} points will go to nobody.\n\nReveal anyway?`
      );
      if (!ok) return;
    }
    const next = update((d) => {
      const dq = d.questions.find((x) => x.id === q.id);
      if (!dq) return;
      const da = dq.answers[index];
      if (!da || da.revealed) return;
      da.revealed = true;
      if (creditTo) {
        const p = d.audience.find((x) => x.id === creditTo);
        if (p) {
          p.score += da.points;
          // Ledger and reveal are written in the SAME update, so they can never
          // diverge across a reload, a remount, or the other window.
          d.creditedBy[da.id] = creditTo;
        }
      }
    });

    fire('ding');
    if (isBoardComplete(currentQuestion(next))) fire('complete');
  }

  function hideSlot(a: Answer): void {
    if (!state || !q) return;
    update((d) => {
      const dq = d.questions.find((x) => x.id === q.id);
      if (!dq) return;
      const da = dq.answers.find((x) => x.id === a.id);
      if (!da || !da.revealed) return;
      da.revealed = false;
      const creditedTo = d.creditedBy[da.id];
      if (creditedTo) {
        const p = d.audience.find((x) => x.id === creditedTo);
        if (p) p.score = Math.max(0, p.score - da.points);
      }
      delete d.creditedBy[da.id];
    });
  }

  function toggleSlot(a: Answer, index: number): void {
    if (a.revealed) hideSlot(a);
    else revealSlot(index);
  }

  function revealAll(): void {
    if (!state || !q) return;
    update((d) => {
      const dq = d.questions.find((x) => x.id === q.id);
      if (!dq) return;
      dq.answers.forEach((a) => {
        if (a.text.trim()) a.revealed = true;
      });
    });
    fire('complete');
  }

  function hideAll(): void {
    if (!state || !q) return;
    // Refunds every credited answer as it clears, so scores always match the board.
    update((d) => {
      clearQuestionBoard(d, q.id);
    });
  }

  function addStrike(): void {
    update((d) => {
      d.strikes = Math.min(MAX_STRIKES, d.strikes + 1);
    });
    fire('buzz');
  }

  function undoStrike(): void {
    update((d) => {
      d.strikes = Math.max(0, d.strikes - 1);
    });
  }

  function clearStrikes(): void {
    update((d) => {
      d.strikes = 0;
    });
  }

  function spin(): void {
    if (!state || spinTimerRef.current) return;
    if (state.audience.length === 0 || state.spotlight.spinning) return;

    update((d) => {
      d.spotlight = { ...d.spotlight, spinning: true, n: d.spotlight.n + 1 };
    });
    fire('spin');

    spinTimerRef.current = setTimeout(() => {
      spinTimerRef.current = null;
      const chosen: string[] = [];

      update((d) => {
        let pool = d.audience.filter((p) => !pickedRef.current.has(p.id));
        if (pool.length === 0) pool = d.audience;
        if (pool.length === 0) {
          d.spotlight = { playerId: null, spinning: false, n: d.spotlight.n + 1 };
          return;
        }
        const pick = pool[Math.floor(Math.random() * pool.length)];
        chosen.push(pick.id);
        d.spotlight = { playerId: pick.id, spinning: false, n: d.spotlight.n + 1 };
      });

      if (chosen.length > 0) {
        // Everyone has had a turn — start a fresh cycle with this pick in it.
        if (pickedRef.current.has(chosen[0])) pickedRef.current.clear();
        pickedRef.current.add(chosen[0]);
        bumpPicked((n) => n + 1);
      }
      fire('spinstop');
    }, SPIN_MS);
  }

  /** Escape hatch: never let a half-finished spin lock the panel. */
  function cancelSpin(): void {
    if (spinTimerRef.current) {
      clearTimeout(spinTimerRef.current);
      spinTimerRef.current = null;
    }
    update((d) => {
      d.spotlight = { ...d.spotlight, spinning: false, n: d.spotlight.n + 1 };
    });
  }

  function overrideSpotlight(playerId: string): void {
    update((d) => {
      d.spotlight = {
        playerId: playerId || null,
        spinning: false,
        n: d.spotlight.n + 1,
      };
    });
    if (playerId) {
      pickedRef.current.add(playerId);
      bumpPicked((n) => n + 1);
    }
  }

  function resetPicked(): void {
    pickedRef.current.clear();
    bumpPicked((n) => n + 1);
  }

  function adjustScore(playerId: string, delta: number): void {
    update((d) => {
      const p = d.audience.find((x) => x.id === playerId);
      if (p) p.score = Math.max(0, p.score + delta);
    });
  }

  function commitScore(playerId: string): void {
    const raw = scoreDraft[playerId];
    setScoreDraft((prev) => {
      const next = { ...prev };
      delete next[playerId];
      return next;
    });
    if (raw === undefined) return;
    const value = Number(raw.trim());
    if (raw.trim() === '' || !Number.isFinite(value)) return;
    update((d) => {
      const p = d.audience.find((x) => x.id === playerId);
      if (p) p.score = Math.max(0, Math.round(value));
    });
  }

  function resetAllScores(): void {
    if (!window.confirm('Reset every score back to 0? This cannot be undone.')) return;
    update((d) => {
      d.audience.forEach((p) => {
        p.score = 0;
      });
      // Scores are gone, so the ledger describing them must go too.
      d.creditedBy = {};
    });
  }

  function goToQuestion(questionId: string): void {
    update((d) => loadQuestion(d, questionId));
  }

  function stepQuestion(dir: 1 | -1): void {
    if (!state) return;
    const list = questionsInRound(state, state.currentRound);
    if (list.length === 0) return;
    const idx = list.findIndex((x) => x.id === state.currentQuestionId);
    const target =
      idx === -1 ? list[0] : list[Math.min(list.length - 1, Math.max(0, idx + dir))];
    if (!target || target.id === state.currentQuestionId) return;
    goToQuestion(target.id);
  }

  function stepRound(dir: 1 | -1): void {
    if (!state) return;
    const rounds = activeRounds(state);
    if (rounds.length === 0) return;
    const idx = rounds.indexOf(state.currentRound);
    const target =
      idx === -1
        ? rounds[0]
        : rounds[Math.min(rounds.length - 1, Math.max(0, idx + dir))];
    const list = questionsInRound(state, target);
    update((d) => {
      d.currentRound = target;
      if (list.length > 0) loadQuestion(d, list[0].id);
    });
  }

  function crownWinner(): void {
    if (!state) return;
    // One irreversible click sitting next to "Show leaderboard" was too easy to
    // hit by accident, and the hall cannot un-see the champion.
    const top = leaderboard(state)[0];
    if (!top) {
      window.alert('Nobody has scored yet — there is no winner to crown.');
      return;
    }
    const ok = window.confirm(
      `Crown ${top.name} with ${top.score} points and end the game?\n\nThe whole hall will see this.`
    );
    if (!ok) return;
    update((d) => {
      d.phase = 'winner';
    });
    fire('fanfare');
  }

  /* ---------------------------------------------------------------- */
  /* Keyboard — registered once, kept fresh through a ref              */
  /* ---------------------------------------------------------------- */

  const onKeyRef = useRef<(e: KeyboardEvent) => void>(() => {});

  onKeyRef.current = (e: KeyboardEvent) => {
    // Never steal browser shortcuts (Ctrl+R must still reload).
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = document.activeElement?.tagName ?? '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (!state || state.questions.length === 0) return;

    if (/^[1-8]$/.test(e.key)) {
      // Reveal only. Un-revealing costs someone points, so it stays a click.
      revealSlot(Number(e.key) - 1);
      return;
    }

    switch (e.key) {
      case 'x':
      case 'X':
        addStrike();
        break;
      case 'z':
      case 'Z':
        undoStrike();
        break;
      case ' ':
        // Also stops the focused button from re-firing on the space bar.
        e.preventDefault();
        spin();
        break;
      case 'ArrowRight':
        e.preventDefault();
        stepQuestion(1);
        break;
      case 'ArrowLeft':
        e.preventDefault();
        stepQuestion(-1);
        break;
      case 'r':
      case 'R':
        revealAll();
        break;
      case 'l':
      case 'L':
        setPhase('leaderboard');
        break;
      default:
        break;
    }
  };

  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKeyRef.current(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  /* ---------------------------------------------------------------- */
  /* Render                                                            */
  /* ---------------------------------------------------------------- */

  const head = (
    <div className="app-head">
      <div className="app-title">
        CONTROL
        <small>JECRC Feud &middot; operator panel</small>
      </div>
      <div className="nav-links">
        <Link className="btn btn-ghost btn-sm" href="/board" target="_blank">
          Open board &#8599;
        </Link>
        <Link className="btn btn-ghost btn-sm" href="/admin">
          Admin
        </Link>
        <Link className="btn btn-ghost btn-sm" href="/">
          Home
        </Link>
        <button
          type="button"
          className={`btn btn-sm ${monitorCues ? 'btn-gold' : 'btn-ghost'}`}
          onClick={() => setMonitorCues((v) => !v)}
          title="Play cues on this laptop too. Leave off when both windows share one speaker, or every sound doubles."
        >
          {monitorCues ? 'Cues: on' : 'Cues: off'}
        </button>
      </div>
    </div>
  );

  // Must render identical markup on the server and on the first client pass.
  if (!state) {
    return (
      <main className="app-shell">
        {head}
        <div className="empty-note">Loading&hellip;</div>
      </main>
    );
  }

  if (state.questions.length === 0) {
    return (
      <main className="app-shell">
        {head}
        <div className="notice notice-warn">
          No questions have been uploaded yet. Open <b>Admin</b> and add your question
          deck first &mdash; the control panel has nothing to drive until then.
        </div>
        <div className="row">
          <Link className="btn btn-gold" href="/admin">
            Go to Admin
          </Link>
        </div>
      </main>
    );
  }

  const rounds = activeRounds(state);
  const roundQuestions = questionsInRound(state, state.currentRound);
  const posIdx = roundQuestions.findIndex((x) => x.id === state.currentQuestionId);
  const roundIdx = rounds.indexOf(state.currentRound);
  const total = boardTotal(state);
  const spot = playerById(state, state.spotlight.playerId);
  const complete = isBoardComplete(q);

  const slots = Array.from(
    { length: ANSWERS_PER_QUESTION },
    (_, i) => q?.answers[i] ?? null
  );

  let playedCount = 0;
  for (const p of state.audience) {
    if (pickedRef.current.has(p.id)) playedCount += 1;
  }

  return (
    <main className="app-shell">
      {head}

      <div className="grid-2">
        {/* ============================= LEFT ============================= */}
        <div>
          {/* --- NOW SHOWING --- */}
          <div className="panel">
            <div className="panel-title">
              <span>Now showing</span>
              <span className={complete ? 'tag tag-ok' : 'tag tag-warn'}>
                {complete ? 'Board cleared' : `${total} on the board`}
              </span>
            </div>

            {q ? (
              <>
                <div className="q-text" style={{ fontSize: 17, lineHeight: 1.35 }}>
                  {q.text || <span className="muted">(this question has no text)</span>}
                </div>
                <div className="q-meta">
                  Round {q.round}
                  {posIdx >= 0
                    ? ` · Question ${posIdx + 1} of ${roundQuestions.length}`
                    : ` · not part of Round ${state.currentRound}`}
                  {' · '}
                  {q.answers.filter((a) => a.revealed && a.text.trim()).length} of{' '}
                  {q.answers.filter((a) => a.text.trim()).length} revealed
                </div>
              </>
            ) : (
              <div className="notice notice-warn" style={{ marginBottom: 0 }}>
                No question is live yet. Load one to start Round {state.currentRound}.
                {roundQuestions.length > 0 && (
                  <div className="row" style={{ marginTop: 8 }}>
                    <button
                      type="button"
                      className="btn btn-gold btn-sm"
                      onClick={() => goToQuestion(roundQuestions[0].id)}
                    >
                      Load question 1 of Round {state.currentRound}
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="row" style={{ marginTop: 14 }}>
              <span className="hint" style={{ letterSpacing: '0.14em' }}>
                PROJECTOR:
              </span>
              {PHASES.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`btn btn-sm ${state.phase === p.id ? 'btn-gold' : 'btn-ghost'}`}
                  onClick={() => setPhase(p.id)}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {/* --- THE BOARD --- */}
          <div className="panel">
            <div className="panel-title">
              <span>The board</span>
              <span className={spotlitId ? 'tag tag-ok' : 'tag tag-warn'}>
                {state.spotlight.spinning
                  ? 'Spinning — no credit'
                  : spot
                    ? `Points to ${spot.name}`
                    : 'No one on the spot'}
              </span>
            </div>

            {q ? (
              <>
                <div className="ctrl-answers">
                  {slots.map((a, i) => {
                    const blank = !a || !a.text.trim();
                    const cls = [
                      'ctrl-answer',
                      a?.revealed ? 'is-revealed' : '',
                      blank ? 'is-blank' : '',
                    ]
                      .filter(Boolean)
                      .join(' ');
                    return (
                      <button
                        key={a ? a.id : `slot-${i}`}
                        type="button"
                        className={cls}
                        disabled={blank}
                        onClick={() => a && toggleSlot(a, i)}
                        title={
                          a?.revealed
                            ? 'Click to hide again and take the points back'
                            : 'Click to reveal'
                        }
                      >
                        <span className="ctrl-num">{i + 1}</span>
                        <span className="ctrl-text">
                          {a && a.text.trim() ? a.text : '— empty —'}
                        </span>
                        <span className="ctrl-pts">{a ? a.points : 0}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="row" style={{ marginTop: 12 }}>
                  <button type="button" className="btn btn-blue btn-sm" onClick={revealAll}>
                    Reveal all
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={hideAll}>
                    Hide all
                  </button>
                  <span className="spacer" />
                  <span className="hint">
                    Reveal all and Hide all never change scores.
                  </span>
                </div>
              </>
            ) : (
              <div className="empty-note">No question is live.</div>
            )}
          </div>

          {/* --- STRIKES --- */}
          <div className="panel">
            <div className="panel-title">
              <span>Strikes</span>
              <span className="tag">Never ends the question</span>
            </div>
            <div className="row">
              <button
                type="button"
                className="btn btn-red btn-lg"
                onClick={addStrike}
                style={{ padding: '16px 34px' }}
              >
                &#10007;&nbsp; STRIKE
              </button>
              <div className="strike-row" style={{ justifySelf: 'auto' }}>
                {STRIKE_SLOTS.map((key, i) => (
                  <div
                    key={key}
                    className={`strike${i < state.strikes ? ' is-on' : ''}`}
                  >
                    &#10007;
                  </div>
                ))}
              </div>
              <span className="spacer" />
              <button type="button" className="btn btn-ghost btn-sm" onClick={undoStrike}>
                Undo strike
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={clearStrikes}>
                Clear strikes
              </button>
            </div>
          </div>
        </div>

        {/* ============================= RIGHT ============================ */}
        <div>
          {/* --- ON THE SPOT --- */}
          <div className="panel">
            <div className="panel-title">
              <span>On the spot</span>
              <span className="tag">
                {playedCount} of {state.audience.length} played
              </span>
            </div>

            {state.audience.length === 0 ? (
              <div className="notice notice-warn" style={{ marginBottom: 0 }}>
                No audience list uploaded. Add names in <b>Admin</b> before spinning.
              </div>
            ) : (
              <>
                <div className="row">
                  <button
                    type="button"
                    className="btn btn-gold btn-lg btn-block"
                    onClick={spin}
                    disabled={state.spotlight.spinning}
                  >
                    {state.spotlight.spinning ? 'SPINNING…' : 'SPIN'}
                  </button>
                </div>

                <div
                  className="q-row is-active"
                  style={{ marginTop: 12, marginBottom: 10 }}
                >
                  <span className="q-badge">{spot ? spot.score : 0}</span>
                  <div>
                    <div className="q-text" style={{ fontSize: 16 }}>
                      {state.spotlight.spinning
                        ? 'Picking someone…'
                        : (spot?.name ?? 'Nobody on the spot')}
                    </div>
                    <div className="q-meta">
                      {state.spotlight.spinning
                        ? 'The board is shuffling names'
                        : spot
                          ? spot.detail || 'One guess, then spin again'
                          : 'Press SPIN or pick someone below'}
                    </div>
                  </div>
                  <span />
                </div>

                <div className="row">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => spot && adjustScore(spot.id, -10)}
                    disabled={!spot}
                  >
                    &minus;10
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => spot && adjustScore(spot.id, -5)}
                    disabled={!spot}
                  >
                    &minus;5
                  </button>
                  <button
                    type="button"
                    className="btn btn-green btn-sm"
                    onClick={() => spot && adjustScore(spot.id, 5)}
                    disabled={!spot}
                  >
                    +5
                  </button>
                  <button
                    type="button"
                    className="btn btn-green btn-sm"
                    onClick={() => spot && adjustScore(spot.id, 10)}
                    disabled={!spot}
                  >
                    +10
                  </button>
                  <span className="spacer" />
                  {state.spotlight.spinning && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={cancelSpin}
                    >
                      Stop spin
                    </button>
                  )}
                </div>

                <label className="field" style={{ marginTop: 12, marginBottom: 8 }}>
                  <span>Override the pick</span>
                  <select
                    className="select"
                    value={state.spotlight.playerId ?? ''}
                    onChange={(e) => {
                      overrideSpotlight(e.target.value);
                      // Hand focus back, or the select keeps swallowing every
                      // keyboard shortcut and re-picks on each arrow key.
                      e.currentTarget.blur();
                    }}
                  >
                    <option value="">— nobody —</option>
                    {state.audience.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                        {p.detail ? ` · ${p.detail}` : ''}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="row">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={resetPicked}
                  >
                    Reset who has played
                  </button>
                  <span className="hint">Spins prefer people who have not gone yet.</span>
                </div>
              </>
            )}
          </div>

          {/* --- FLOW --- */}
          <div className="panel">
            <div className="panel-title">
              <span>Flow</span>
              <span className="tag">
                Round {state.currentRound} of {rounds.length || 1}
              </span>
            </div>

            <div className="row">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => stepQuestion(-1)}
                disabled={roundQuestions.length === 0 || posIdx <= 0}
              >
                &larr; Previous question
              </button>
              <button
                type="button"
                className="btn btn-blue"
                onClick={() => stepQuestion(1)}
                disabled={
                  roundQuestions.length === 0 || posIdx >= roundQuestions.length - 1
                }
              >
                Next question &rarr;
              </button>
            </div>
            <p className="hint" style={{ margin: '8px 0 14px' }}>
              Moving question clears strikes, the spotlight and every reveal on the new
              board. Scores already awarded are kept.
            </p>

            <div className="row">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => stepRound(-1)}
                disabled={rounds.length === 0 || roundIdx === 0}
              >
                &larr; Previous round
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => stepRound(1)}
                disabled={
                  rounds.length === 0 || (roundIdx !== -1 && roundIdx >= rounds.length - 1)
                }
              >
                Next round &rarr;
              </button>
            </div>

            <div className="row" style={{ marginTop: 14 }}>
              <button
                type="button"
                className="btn btn-blue btn-sm"
                onClick={() => setPhase('leaderboard')}
              >
                Show leaderboard
              </button>
              <button type="button" className="btn btn-gold btn-sm" onClick={crownWinner}>
                Crown winner
              </button>
            </div>
          </div>

          {/* --- SCORES --- */}
          <div className="panel">
            <div className="panel-title">
              <span>Scores</span>
              <span className="tag">{state.audience.length} people</span>
            </div>

            {state.audience.length === 0 ? (
              <div className="empty-note">
                No audience list yet. Upload names in Admin.
              </div>
            ) : (
              <>
                <div className="scroll-y">
                  {state.audience.map((p) => (
                    <div
                      key={p.id}
                      className={`q-row${p.id === state.spotlight.playerId ? ' is-active' : ''}`}
                    >
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => adjustScore(p.id, -5)}
                        title="Take 5 points off"
                      >
                        &minus;5
                      </button>
                      <div>
                        <div className="q-text">{p.name}</div>
                        {p.detail && <div className="q-meta">{p.detail}</div>}
                      </div>
                      <div className="row" style={{ flexWrap: 'nowrap' }}>
                        <input
                          className="input input-sm"
                          type="number"
                          inputMode="numeric"
                          style={{ width: 72, textAlign: 'center' }}
                          value={scoreDraft[p.id] ?? String(p.score)}
                          onChange={(e) =>
                            setScoreDraft((prev) => ({ ...prev, [p.id]: e.target.value }))
                          }
                          onBlur={() => commitScore(p.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') e.currentTarget.blur();
                          }}
                          aria-label={`Score for ${p.name}`}
                        />
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => adjustScore(p.id, 5)}
                          title="Add 5 points"
                        >
                          +5
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="row" style={{ marginTop: 12 }}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={resetAllScores}
                  >
                    Reset all scores to 0
                  </button>
                  <span className="hint">Type a score and press Enter to set it exactly.</span>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* --- KEYBOARD --- */}
      <div className="panel">
        <div className="panel-title">
          <span>Keyboard</span>
          <span className="tag">Ignored while typing in a field</span>
        </div>
        <div className="row" style={{ gap: 18 }}>
          <span className="hint">
            <span className="kbd">1</span>&ndash;<span className="kbd">8</span> reveal that
            answer
          </span>
          <span className="hint">
            <span className="kbd">X</span> strike
          </span>
          <span className="hint">
            <span className="kbd">Z</span> undo strike
          </span>
          <span className="hint">
            <span className="kbd">Space</span> spin
          </span>
          <span className="hint">
            <span className="kbd">&larr;</span> <span className="kbd">&rarr;</span> previous
            / next question
          </span>
          <span className="hint">
            <span className="kbd">R</span> reveal all
          </span>
          <span className="hint">
            <span className="kbd">L</span> leaderboard
          </span>
        </div>
      </div>
    </main>
  );
}
