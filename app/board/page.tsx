'use client';

/**
 * The projector screen.
 *
 * This is the only window the hall ever sees, so it carries no controls beyond a
 * single audio-unlock button on the title card and a nearly invisible fullscreen
 * affordance for a mouse-only operator. Everything else is driven from the
 * control panel in the other window and arrives through the shared store.
 *
 * Two things are deliberately client-only because they would otherwise break
 * hydration: the spotlight shuffle (interval) and every sound (needs a user
 * gesture first).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { ROUND_ANNOUNCE_MS, handleGameKey, useGameActions } from '@/lib/actions';
import { isAudioUnlocked, playSound, unlockAudio } from '@/lib/sound';
import {
  ANSWERS_PER_QUESTION,
  MAX_STRIKES,
  activeRounds,
  boardTotal,
  currentQuestion,
  isSpecialRound,
  playerById,
  questionsInRound,
  roundLabel,
  soloTeam,
  type Answer,
} from '@/lib/types';

/**
 * Stage curtains that part when a round opens.
 *
 * Given a `key` that changes per round, React remounts it and the CSS
 * animations replay from the top — which is how the reveal re-triggers without
 * any JavaScript timing.
 */
function Curtains() {
  return (
    <div className="curtain" aria-hidden="true">
      <div className="curtain-panel curtain-left" />
      <div className="curtain-panel curtain-right" />
      <div className="curtain-valance" />
    </div>
  );
}

/** Milliseconds between shuffled names while the wheel is spinning. */
const SHUFFLE_MS = 80;
/** Tick the spin sound every Nth shuffle frame so it does not machine-gun. */
const TICK_EVERY = 5;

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
  const [cursorHidden, setCursorHidden] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [countdown, setCountdown] = useState(0);

  // Values pulled out so effects can depend on primitives, not on the whole
  // state object (which gets a new identity on every single sync message).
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
   * Round-opening countdown.
   *
   * Purely visual — the actual hand-over to the question is scheduled by the
   * window that pressed NEXT ROUND, so play still begins on time even if this
   * window is opened late or refreshed mid-count.
   */
  const announcing = state?.announcing ?? false;
  const announceRound = state?.currentRound ?? 0;
  useEffect(() => {
    if (!announcing) {
      setCountdown(0);
      return undefined;
    }
    setCountdown(Math.round(ROUND_ANNOUNCE_MS / 1000));
    const id = window.setInterval(() => {
      setCountdown((c) => (c > 0 ? c - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, [announcing, announceRound]);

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
  /** Which round the NEXT ROUND control should jump to, or null on the last one. */
  const boardRounds = activeRounds(state);
  const boardRoundIdx = boardRounds.indexOf(state.currentRound);
  const nextRoundNum =
    boardRoundIdx >= 0
      ? (boardRounds[boardRoundIdx + 1] ?? null)
      : (boardRounds[0] ?? null);

  const soloTeamForBoard = state.mode === 'solo' ? soloTeam(state) : null;

  /**
   * Mid-game NEXT ROUND, for an operator standing at the projector.
   *
   * It fades out with the cursor exactly like the fullscreen control, so the
   * hall never sees a button parked on the board. Ending a round early is
   * destructive, so it confirms first — there is no undo in front of an audience.
   */
  const nextRoundBtn =
    state.phase === 'question' ? (
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        onClick={() => {
          const target = nextRoundNum;
          const label =
            target !== null ? `move on to Round ${target}` : 'end the show on a black screen';
          if (!window.confirm(`End Round ${state.currentRound} now and ${label}?`)) return;
          if (target !== null) actions.startRound(target);
          else actions.endShow();
        }}
        style={{
          position: 'fixed',
          left: 14,
          bottom: 14,
          zIndex: 50,
          opacity: cursorHidden ? 0 : 0.28,
          transition: 'opacity 0.35s ease',
        }}
      >
        {nextRoundNum !== null ? `Next round (${nextRoundNum}) →` : 'Finish → black screen'}
      </button>
    ) : null;

  /**
   * The escape hatch on the round-opening screen.
   *
   * That screen runs itself — the countdown hands over to the board on its own —
   * so an operator standing at the projector who needs to stop the show right
   * there had nothing to click, only the B shortcut.
   *
   * Top right, not bottom right: the fullscreen affordance already owns the
   * bottom-right corner in every phase, and stacking two ghost buttons there
   * invites the wrong one being hit in a dark hall.
   *
   * Unlike the other corner controls this one never fades to nothing. The
   * round-opening screen lasts 10s (ROUND_ANNOUNCE_MS) and the cursor hides
   * after 3s of stillness — an operator watching the countdown would have been
   * looking at an invisible button for the other 7s, which is exactly when they
   * need it. It dims out of the way instead of disappearing. Confirms first,
   * because the hall watches it happen.
   */
  const escapeBtn =
    state.phase === 'roundbreak' ? (
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        onClick={() => {
          if (
            !window.confirm(
              'Stop here and black out the projector?\n\nPress Escape on either window to bring it back.'
            )
          ) {
            return;
          }
          actions.endShow();
        }}
        style={{
          position: 'fixed',
          right: 14,
          top: 14,
          zIndex: 50,
          opacity: cursorHidden ? 0.55 : 1,
          transition: 'opacity 0.35s ease',
        }}
      >
        Escape &rarr; black screen
      </button>
    ) : null;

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
            <span
              className={
                'round-chip' +
                (isSpecialRound(state, state.currentRound) ? ' is-double' : '')
              }
            >
              {roundLabel(state, state.currentRound).toUpperCase()}
            </span>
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

  if (state.phase === 'roundbreak' && isSpecialRound(state, state.currentRound)) {
    // The student council gets its own entrance: the screen blacks out, a light
    // sweeps across it, and the callout lands word by word.
    const sp = settings.special;
    screen = (
      <div className="special-screen">
        <Curtains key={`curtain-special-${state.currentRound}`} />
        <div className="special-inner">
          <span className="special-badge">{sp.label || 'SPECIAL ROUND'}</span>

          <div className="special-callout">
            {(sp.callout || 'YOUR TURN').split(/\s+/).map((word, i) => (
              <span
                key={`${word}-${i}`}
                style={{ animationDelay: `${1.95 + i * 0.18}s` }}
              >
                {word}
              </span>
            ))}
          </div>

          {sp.subCallout ? <p className="special-sub">{sp.subCallout}</p> : null}

          {state.announcing ? (
            <span className="special-count">{countdown > 0 ? countdown : 'GO'}</span>
          ) : (
            <p className="special-sub">Get ready</p>
          )}
        </div>
      </div>
    );
  } else if (state.phase === 'roundbreak') {
    screen = (
      <div className="center-screen">
        <Curtains key={`curtain-round-${state.currentRound}`} />
        <div className="center-inner">
          <p className="kicker">
            {state.announcing ? 'Coming up next' : 'Between rounds'}
          </p>
          <h1 className="mega-title">ROUND {state.currentRound}</h1>
          {/* Just the word. The count and the team name were noise on a screen
              the hall only looks at for a few seconds. */}
          <p className="mega-sub">Question</p>

          {state.announcing ? (
            <div
              style={{
                marginTop: '2vh',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '0.6vh',
              }}
            >
              <span className="kicker">Starting in</span>
              <span
                className="mega-title"
                style={{ fontSize: 'clamp(64px, 16vw, 240px)', lineHeight: 1 }}
                aria-live="polite"
              >
                {countdown > 0 ? countdown : 'GO'}
              </span>
            </div>
          ) : (
            <p className="kicker">Get ready</p>
          )}
        </div>
      </div>
    );
  }

  /* ---- thank you (three strikes) ---------------------------------- */

  if (state.phase === 'thanks') {
    const scored = state.mode === 'solo' ? soloTeamForBoard : null;
    // The round can end two ways, and the hall should be told which.
    const byStrikes = state.strikes >= MAX_STRIKES;
    // The special round ends on its punchline instead of the usual sign-off —
    // deliberately the same line whether they won or lost.
    const wasSpecial = isSpecialRound(state, state.currentRound);
    const punchline = settings.special.endingLine.trim();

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
          {wasSpecial && punchline ? (
            <>
              <h1 className="punchline">{punchline}</h1>
              <p className="mega-sub">Thank you for playing</p>
            </>
          ) : (
            <h1 className="mega-title">THANK YOU FOR PLAYING</h1>
          )}
          {scored ? (
            <p className="mega-sub">
              {scored.name} &mdash; {scored.score} points
            </p>
          ) : (
            <p className="mega-sub">Round {state.currentRound} complete</p>
          )}

          {/*
            Drive the game onward from this window too, not only from control.

            Two ways out, because the round ending is not the same decision as
            the show ending: carry on to the next round, or stop here. On the
            last round there is nothing to carry on to, so the exit is the only
            button and it takes the primary styling.
          */}
          <div
            style={{
              marginTop: '1vh',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 'clamp(10px, 1.6vw, 22px)',
              flexWrap: 'wrap',
            }}
          >
            {nextRoundNum !== null ? (
              <>
                <button
                  type="button"
                  className="btn btn-gold btn-lg"
                  onClick={() => actions.startRound(nextRoundNum)}
                >
                  NEXT ROUND &rarr; Round {nextRoundNum}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => {
                    if (
                      !window.confirm(
                        'End the show here and black out the projector?\n\nPress Escape on either window to bring it back.'
                      )
                    ) {
                      return;
                    }
                    actions.endShow();
                  }}
                >
                  Exit
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn btn-gold btn-lg"
                onClick={() => actions.endShow()}
              >
                END THE SHOW
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  /* ---- blackout: the end of the show ------------------------------ */

  /*
    Deliberately empty. No standings, no champion, no confetti — the projector
    just goes black and the hall is done. Escape (either window) brings the
    title card back.
  */
  if (state.phase === 'blackout') {
    screen = <div className="blackout" />;
  }

  // Black means black: the corner controls and the strike flash would each put
  // light back on the projector, so they sit this phase out. F still toggles
  // fullscreen and Escape still leaves, both from the keyboard.
  const blacked = state.phase === 'blackout';

  return (
    <main style={{ cursor: blacked || cursorHidden ? 'none' : 'auto' }}>
      {screen}

      {flashStrike && !blacked ? (
        <div className="strike-flash" aria-hidden="true">
          <span>X</span>
        </div>
      ) : null}

      {blacked ? null : nextRoundBtn}
      {blacked ? null : escapeBtn}
      {blacked ? null : fullscreenBtn}
    </main>
  );
}
