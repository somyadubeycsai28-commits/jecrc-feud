'use client';

/**
 * The projector screen.
 *
 * This is the only window the hall ever sees, so it carries no controls beyond a
 * single audio-unlock button on the title card and a nearly invisible fullscreen
 * affordance for a mouse-only operator. Everything else is driven from the
 * control panel in the other window and arrives through the shared store.
 *
 * Three things are deliberately client-only because they would otherwise break
 * hydration: the confetti (Math.random), the spotlight shuffle (interval) and
 * every sound (needs a user gesture first).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { handleGameKey, useGameActions } from '@/lib/actions';
import { isAudioUnlocked, playSound, unlockAudio } from '@/lib/sound';
import {
  ANSWERS_PER_QUESTION,
  MAX_STRIKES,
  boardTotal,
  currentQuestion,
  leaderboard,
  makeId,
  playerById,
  questionsInRound,
  soloTeam,
  type Answer,
} from '@/lib/types';

/** Confetti palette — gold, blue, red, white, green. */
const CONFETTI_COLORS = ['#ffc72c', '#1e5ae0', '#e11d2e', '#ffffff', '#17a44c'];
const CONFETTI_COUNT = 60;

/** How many people fit on the projector leaderboard before it stops being readable. */
const TOP_N = 10;

/** Milliseconds between shuffled names while the wheel is spinning. */
const SHUFFLE_MS = 80;
/** Tick the spin sound every Nth shuffle frame so it does not machine-gun. */
const TICK_EVERY = 5;

type ConfettiPiece = {
  id: string;
  left: number;
  duration: number;
  delay: number;
  color: string;
};

export default function BoardPage() {
  // The projector window runs the SAME actions as the control panel, because a
  // key press only ever reaches the focused window. An operator standing at the
  // projector must be able to drive the game from here.
  const actions = useGameActions();
  const { state } = actions;

  /* ---------------------------------------------------------------- */
  /* Local, client-only view state                                     */
  /* ---------------------------------------------------------------- */

  const [audioReady, setAudioReady] = useState(false);
  const [shuffleName, setShuffleName] = useState('');
  const [locked, setLocked] = useState(false);
  const [flashStrike, setFlashStrike] = useState(false);
  const [confetti, setConfetti] = useState<ConfettiPiece[]>([]);
  const [cursorHidden, setCursorHidden] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Values pulled out so effects can depend on primitives, not on the whole
  // state object (which gets a new identity on every single sync message).
  const phase = state?.phase ?? null;
  const strikes = state?.strikes ?? null;
  const spinning = state?.spotlight.spinning ?? false;
  const spinN = state?.spotlight.n ?? 0;
  const soundN = state?.sound.n ?? 0;
  const soundKind = state?.sound.kind ?? 'ding';

  const lastSoundRef = useRef<number | null>(null);
  const prevStrikesRef = useRef<number | null>(null);
  const prevSpinningRef = useRef(false);
  /** Names the shuffle can flash through: team members in solo, the hall otherwise. */
  const shufflePoolRef = useRef<string[]>([]);

  // Keep the newest pool reachable from inside the shuffle interval without
  // making the interval restart every time the state syncs.
  useEffect(() => {
    if (!state) {
      shufflePoolRef.current = [];
      return;
    }
    shufflePoolRef.current =
      state.mode === 'solo'
        ? soloTeam(state)?.members ?? []
        : state.audience.map((p) => p.name);
  });

  /* ---------------------------------------------------------------- */
  /* Audio                                                             */
  /* ---------------------------------------------------------------- */

  // A previous visit to this window may already have unlocked audio.
  useEffect(() => {
    if (isAudioUnlocked()) setAudioReady(true);
  }, []);

  const unlock = useCallback(() => {
    unlockAudio();
    setAudioReady(true);
  }, []);

  /**
   * Safety net: ANY click or keypress anywhere in this window arms the audio.
   *
   * The "Tap to start" button only exists on the title card, so an operator who
   * opened the board while the control panel was already on a question — or who
   * reloaded the projector mid-show — would sail past it and run the whole game
   * silently, with no buzzer and no way to tell why.
   */
  useEffect(() => {
    if (audioReady) return undefined;
    const arm = () => {
      unlockAudio();
      setAudioReady(true);
    };
    window.addEventListener('pointerdown', arm, { once: true });
    window.addEventListener('keydown', arm, { once: true });
    return () => {
      window.removeEventListener('pointerdown', arm);
      window.removeEventListener('keydown', arm);
    };
  }, [audioReady]);

  // Play whatever the control panel fired. The ref makes sure a re-render can
  // never replay a sound, and the first observed value is only recorded.
  useEffect(() => {
    if (!state) return;
    if (lastSoundRef.current === null) {
      lastSoundRef.current = soundN;
      return;
    }
    if (soundN === lastSoundRef.current) return;
    lastSoundRef.current = soundN;
    if (!isAudioUnlocked()) return;
    playSound(soundKind);
  }, [state, soundN, soundKind]);

  /* ---------------------------------------------------------------- */
  /* Strike flash — only on an increase, never on reset or first mount */
  /* ---------------------------------------------------------------- */

  useEffect(() => {
    if (strikes === null) return;
    const prev = prevStrikesRef.current;
    prevStrikesRef.current = strikes;
    if (prev === null || strikes <= prev) return;

    setFlashStrike(true);
    const t = window.setTimeout(() => setFlashStrike(false), 1000);
    return () => window.clearTimeout(t);
  }, [strikes]);

  /* ---------------------------------------------------------------- */
  /* Spotlight shuffle                                                 */
  /* ---------------------------------------------------------------- */

  useEffect(() => {
    if (!spinning) return;

    let frame = 0;
    const id = window.setInterval(() => {
      const pool = shufflePoolRef.current;
      if (pool.length === 0) return;
      const pick = pool[Math.floor(Math.random() * pool.length)];
      if (pick) setShuffleName(pick);
      frame += 1;
      if (frame % TICK_EVERY === 0 && isAudioUnlocked()) playSound('spin');
    }, SHUFFLE_MS);

    return () => window.clearInterval(id);
  }, [spinning, spinN]);

  // Pop the winner in for a moment once the wheel stops.
  useEffect(() => {
    const was = prevSpinningRef.current;
    prevSpinningRef.current = spinning;

    if (spinning) {
      setLocked(false);
      return;
    }
    if (!was) return;

    setLocked(true);
    const t = window.setTimeout(() => setLocked(false), 1200);
    return () => window.clearTimeout(t);
  }, [spinning]);

  /* ---------------------------------------------------------------- */
  /* Confetti — generated on the client only, or hydration would break */
  /* ---------------------------------------------------------------- */

  useEffect(() => {
    if (phase !== 'winner') {
      setConfetti((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    setConfetti(
      Array.from({ length: CONFETTI_COUNT }, () => ({
        id: makeId('cf'),
        left: Math.random() * 100,
        duration: 2.6 + Math.random() * 2.6,
        delay: Math.random() * 4.5,
        color: CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)],
      }))
    );
  }, [phase]);

  /* ---------------------------------------------------------------- */
  /* Fullscreen                                                        */
  /* ---------------------------------------------------------------- */

  const toggleFullscreen = useCallback(() => {
    try {
      const root = document.documentElement;
      if (!document.fullscreenElement) {
        if (typeof root.requestFullscreen !== 'function') return;
        const p = root.requestFullscreen();
        if (p && typeof p.catch === 'function') p.catch(() => undefined);
      } else {
        if (typeof document.exitFullscreen !== 'function') return;
        const p = document.exitFullscreen();
        if (p && typeof p.catch === 'function') p.catch(() => undefined);
      }
    } catch {
      /* some projectors / kiosk browsers refuse — never crash the show */
    }
  }, []);

  // Any real click or keypress also doubles as the audio gesture, in case the
  // operator jumped straight past the title card.
  const onFullscreenClick = useCallback(() => {
    if (!isAudioUnlocked()) unlock();
    toggleFullscreen();
  }, [toggleFullscreen, unlock]);

  /**
   * Keyboard. Registered once and kept fresh through a ref, so the listener is
   * not torn down and rebuilt on every state sync.
   *
   * `quiet: true` suppresses the confirm dialogs the control panel shows — a
   * browser prompt on a 20-foot projector in front of the whole hall is never
   * acceptable.
   */
  const onKeyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  onKeyRef.current = (e: KeyboardEvent) => {
    if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      onFullscreenClick();
      return;
    }
    handleGameKey(e, actions, { quiet: true });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => onKeyRef.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /**
   * Track real fullscreen state.
   *
   * A key press only reaches this window when this window has focus, so an
   * operator sitting in the control panel can press F all night and nothing
   * happens. Knowing whether we are actually fullscreen lets the button stay
   * clearly visible until the job is done, instead of hiding at 28% opacity.
   */
  useEffect(() => {
    const sync = () => setIsFullscreen(Boolean(document.fullscreenElement));
    sync();
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);

  /* ---------------------------------------------------------------- */
  /* Hide the mouse pointer after 3s — a cursor on the projector looks  */
  /* amateur                                                           */
  /* ---------------------------------------------------------------- */

  useEffect(() => {
    let t = window.setTimeout(() => setCursorHidden(true), 3000);
    const onMove = () => {
      setCursorHidden(false);
      window.clearTimeout(t);
      t = window.setTimeout(() => setCursorHidden(true), 3000);
    };
    window.addEventListener('mousemove', onMove);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('mousemove', onMove);
    };
  }, []);

  /* ---------------------------------------------------------------- */
  /* Render                                                            */
  /* ---------------------------------------------------------------- */

  // Nothing is known until the browser has hydrated. Rendering anything else
  // here would produce a server/client mismatch.
  if (!state) {
    return (
      <main className="center-screen">
        <p className="kicker">Loading&hellip;</p>
      </main>
    );
  }

  const { settings } = state;
  const question = currentQuestion(state);
  /**
   * One shape for both modes, so the leaderboard and winner screens do not need
   * to know whether they are showing people or a team.
   */
  const soloTeamForBoard = state.mode === 'solo' ? soloTeam(state) : null;
  const rows: { id: string; name: string; detail: string; score: number }[] =
    soloTeamForBoard
      ? [
          {
            id: soloTeamForBoard.id,
            name: soloTeamForBoard.name,
            detail: soloTeamForBoard.members.join(' · '),
            score: soloTeamForBoard.score,
          },
        ]
      : leaderboard(state).map((p) => ({
          id: p.id,
          name: p.name,
          detail: p.detail,
          score: p.score,
        }));

  // Prominent until we are actually fullscreen, then it fades away with the
  // cursor so the hall never sees a button on the projector.
  const fullscreenBtn = (
    <button
      type="button"
      className={`btn btn-sm ${isFullscreen ? 'btn-ghost' : 'btn-gold'}`}
      onClick={onFullscreenClick}
      style={{
        position: 'fixed',
        right: 14,
        bottom: 14,
        zIndex: 50,
        opacity: isFullscreen ? (cursorHidden ? 0 : 0.25) : 1,
        transition: 'opacity 0.35s ease',
      }}
    >
      {isFullscreen ? 'Exit fullscreen (F)' : 'Click here for fullscreen (F)'}
    </button>
  );

  /* ---- title ------------------------------------------------------ */

  let screen = null;

  if (state.phase === 'title') {
    screen = (
      <div className="center-screen">
        <div className="center-inner">
          <p className="kicker">Survey says</p>
          <h1 className="mega-title">{settings.eventTitle}</h1>
          {settings.eventSubtitle.trim() ? (
            <p className="mega-sub">{settings.eventSubtitle}</p>
          ) : null}
          {audioReady ? (
            <p className="kicker">Waiting for the host&hellip;</p>
          ) : (
            <button
              type="button"
              className="btn btn-gold btn-lg"
              onClick={unlock}
              style={{ marginTop: '2vh' }}
            >
              Tap to start
            </button>
          )}
        </div>
      </div>
    );
  }

  /* ---- the board -------------------------------------------------- */

  if (state.phase === 'question') {
    const inRound = questionsInRound(state, state.currentRound);
    const qIndex = question ? inRound.findIndex((q) => q.id === question.id) : -1;

    // Always exactly eight slots; anything the upload did not fill stays dark.
    const slots: (Answer | null)[] = Array.from(
      { length: ANSWERS_PER_QUESTION },
      (_, i) => question?.answers[i] ?? null
    );

    const player = playerById(state, state.spotlight.playerId);
    const isSolo = state.mode === 'solo';
    const team = soloTeam(state);
    // Solo spins through the team's members; audience mode through the whole hall.
    const poolSize = isSolo ? (team?.members.length ?? 0) : state.audience.length;
    const isShuffling = state.spotlight.spinning && poolSize > 0;
    const onTheSpot = isSolo ? state.spotlight.memberName : player?.name ?? null;
    const onTheSpotDetail = isSolo ? null : player?.detail ?? null;

    screen = (
      <div className="stage">
        <div className="stage-head">
          <div className="brand">
            {settings.eventTitle}
            {settings.eventSubtitle.trim() ? (
              <small>{settings.eventSubtitle}</small>
            ) : null}
          </div>

          <div className="row" style={{ gap: 'clamp(10px, 1.4vw, 22px)' }}>
            <span className="round-chip">ROUND {state.currentRound}</span>
            {qIndex >= 0 ? (
              <span className="kicker">
                Q {qIndex + 1} / {inRound.length}
              </span>
            ) : null}
          </div>
        </div>

        <div className="question-banner">
          {question && question.text.trim()
            ? question.text
            : 'Waiting for the next question…'}
        </div>

        <div className="board-wrap">
          <div className="board">
            {slots.map((a, i) => {
              const blank = !a || a.text.trim() === '';
              const revealed = !blank && !!a && a.revealed;
              return (
                <div
                  key={a ? a.id : `slot-${i}`}
                  className={
                    'slot' + (revealed ? ' is-revealed' : '') + (blank ? ' is-empty' : '')
                  }
                >
                  <div className="slot-inner">
                    <div className="slot-face slot-front">
                      <span>{i + 1}</span>
                    </div>
                    <div className="slot-face slot-back">
                      <div className="slot-text">{a ? a.text : ''}</div>
                      <div className="slot-points">{a ? a.points : ''}</div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div
          className={
            'spotlight' +
            (isShuffling ? ' is-spinning' : '') +
            (!state.spotlight.spinning && locked ? ' is-locked' : '')
          }
        >
          <span className="spotlight-label">On the spot</span>

          {isShuffling ? (
            <span className="spotlight-name">{shuffleName || '…'}</span>
          ) : onTheSpot ? (
            <>
              <span className="spotlight-name">{onTheSpot}</span>
              {onTheSpotDetail ? (
                <span className="spotlight-detail">{onTheSpotDetail}</span>
              ) : null}
            </>
          ) : (
            <span className="spotlight-detail muted">Anchor picks the next player</span>
          )}

          {/* Solo mode: the team and its running score sit beside the player. */}
          {isSolo && team ? (
            <>
              <span className="spotlight-label" style={{ marginLeft: 'auto' }}>
                {team.name}
              </span>
              <span className="spotlight-name">{team.score}</span>
            </>
          ) : null}
        </div>

        <div className="board-foot">
          <div className="spacer" />

          <div className="total-pill">
            <b>{boardTotal(state)}</b>
            <span>Points on the board</span>
          </div>

          <div className="strike-row">
            {Array.from({ length: MAX_STRIKES }, (_, i) => (
              <div
                key={`strike-${i}`}
                className={'strike' + (i < state.strikes ? ' is-on' : '')}
              >
                X
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  /* ---- round break ------------------------------------------------ */

  if (state.phase === 'roundbreak') {
    screen = (
      <div className="center-screen">
        <div className="center-inner">
          <p className="kicker">That&rsquo;s the end of the round</p>
          <h1 className="mega-title">ROUND {state.currentRound}</h1>
          <p className="mega-sub">Get ready</p>
        </div>
      </div>
    );
  }

  /* ---- thank you (three strikes) ---------------------------------- */

  if (state.phase === 'thanks') {
    const scored = state.mode === 'solo' ? soloTeamForBoard : null;
    // The round can end two ways, and the hall should be told which.
    const byStrikes = state.strikes >= MAX_STRIKES;
    screen = (
      <div className="center-screen">
        <div className="center-inner">
          {byStrikes ? (
            <div className="strike-row">
              {Array.from({ length: MAX_STRIKES }, (_, i) => (
                <div className="strike is-on" key={`out-${i}`}>
                  X
                </div>
              ))}
            </div>
          ) : null}
          <p className="kicker">
            {byStrikes
              ? 'Three strikes — that’s the round'
              : 'Every answer found — the board is cleared'}
          </p>
          <h1 className="mega-title">THANK YOU FOR PLAYING</h1>
          {scored ? (
            <p className="mega-sub">
              {scored.name} &mdash; {scored.score} points
            </p>
          ) : (
            <p className="mega-sub">Round {state.currentRound} complete</p>
          )}
        </div>
      </div>
    );
  }

  /* ---- leaderboard ------------------------------------------------ */

  if (state.phase === 'leaderboard') {
    const shown = rows.slice(0, TOP_N);
    const hidden = rows.length - shown.length;

    screen = (
      <div className="center-screen">
        <div className="center-inner">
          <p className="kicker">Standings</p>
          <h2 className="mega-title" style={{ fontSize: 'clamp(34px, 7vw, 96px)' }}>
            LEADERBOARD
          </h2>

          {shown.length === 0 ? (
            <p className="empty-note">
              Nobody is on the board yet.
              <br />
              The first correct answer puts a name up here.
            </p>
          ) : (
            <>
              <ol className="leader-list">
                {shown.map((p, i) => (
                  <li
                    key={p.id}
                    className={'leader-row' + (i < 3 ? ` rank-${i + 1}` : '')}
                  >
                    <span className="leader-rank">{i + 1}</span>
                    <span className="leader-name">
                      {p.name}
                      {p.detail ? (
                        <span className="leader-detail">{p.detail}</span>
                      ) : null}
                    </span>
                    <span className="leader-score">{p.score}</span>
                  </li>
                ))}
              </ol>
              {hidden > 0 ? (
                <p className="kicker">
                  + {hidden} more {hidden === 1 ? 'player' : 'players'} scoring
                </p>
              ) : null}
            </>
          )}
        </div>
      </div>
    );
  }

  /* ---- winner ----------------------------------------------------- */

  if (state.phase === 'winner') {
    const champion = rows.length > 0 ? rows[0] : null;
    const runnersUp = rows.slice(1, 3);

    screen = (
      <div className="center-screen">
        {champion ? (
          <div className="confetti" aria-hidden="true">
            {confetti.map((c) => (
              <i
                key={c.id}
                style={{
                  left: `${c.left}%`,
                  animationDuration: `${c.duration}s`,
                  animationDelay: `${c.delay}s`,
                  backgroundColor: c.color,
                }}
              />
            ))}
          </div>
        ) : null}

        <div className="center-inner" style={{ position: 'relative', zIndex: 6 }}>
          {champion ? (
            <>
              <p className="kicker">Champion</p>
              <h1 className="mega-title">{champion.name}</h1>
              <p className="mega-sub">{champion.score} points</p>

              {runnersUp.length > 0 ? (
                <ol className="leader-list" style={{ marginTop: '2vh' }}>
                  {runnersUp.map((p, i) => (
                    <li key={p.id} className={`leader-row rank-${i + 2}`}>
                      <span className="leader-rank">{i + 2}</span>
                      <span className="leader-name">
                        {p.name}
                        {p.detail ? (
                          <span className="leader-detail">{p.detail}</span>
                        ) : null}
                      </span>
                      <span className="leader-score">{p.score}</span>
                    </li>
                  ))}
                </ol>
              ) : null}
            </>
          ) : (
            <>
              <p className="kicker">Champion</p>
              <h1 className="mega-title">No scores yet</h1>
              <p className="mega-sub">Nobody made it onto the board</p>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <main style={{ cursor: cursorHidden ? 'none' : 'auto' }}>
      {screen}

      {flashStrike ? (
        <div className="strike-flash" aria-hidden="true">
          <span>X</span>
        </div>
      ) : null}

      {fullscreenBtn}
    </main>
  );
}
