'use client';

/**
 * Every action that changes the game.
 *
 * These live here rather than inside the control panel because BOTH windows
 * need them: the operator drives from the control panel, but the projector
 * window has to accept the same shortcuts when it is the focused window (a key
 * press only ever reaches the window that has focus). Two copies of the scoring
 * and credit logic would drift apart within a week, so there is exactly one.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useGame } from './store.ts';
import {
  MAX_STRIKES,
  activeRounds,
  addScore,
  clearQuestionBoard,
  creditTargetId,
  currentQuestion,
  isBoardComplete,
  questionsInRound,
  soloTeam,
  type Answer,
  type GameState,
  type Phase,
} from './types.ts';

/** How long the name shuffle runs before it lands on someone. */
export const SPIN_MS = 2200;

/**
 * Pause between the last answer flipping and the thank-you screen taking over.
 * The whole point of clearing a board is that the hall gets to SEE it complete,
 * so this must not be instant.
 */
export const BOARD_COMPLETE_MS = 3200;

/**
 * How long the round-opening screen holds before play begins. Long enough for
 * the curtains to part, the anchor to introduce the round, and the hall to
 * settle before the first question appears.
 */
export const ROUND_ANNOUNCE_MS = 10000;

/**
 * Make a question live and wipe everything that belonged to the previous one,
 * so a re-run of the same deck always starts from a clean board.
 */
export function loadQuestion(draft: GameState, questionId: string): void {
  const q = draft.questions.find((x) => x.id === questionId);
  // Clear the board we are LEAVING and the one we are arriving at, refunding
  // any points that were credited. Blindly un-revealing left the points on the
  // scoreboard while the tile went dark, so the same answer could be paid twice.
  if (draft.currentQuestionId) clearQuestionBoard(draft, draft.currentQuestionId);
  clearQuestionBoard(draft, questionId);
  draft.currentQuestionId = questionId;
  draft.strikes = 0;
  draft.spotlight = {
    playerId: null,
    memberName: null,
    spinning: false,
    n: draft.spotlight.n + 1,
  };
  if (q) draft.currentRound = q.round;
}

export type RevealOptions = {
  /**
   * Skip the "nobody will get these points" confirmation.
   * The projector window sets this: a browser dialog on a 20-foot screen in
   * front of the whole hall is never acceptable.
   */
  quiet?: boolean;
};

export function useGameActions() {
  const { state, update, fire, replace } = useGame();

  /** People already put on the spot this session; we prefer everyone else. */
  const pickedRef = useRef<Set<string>>(new Set());
  const [pickedTick, bumpPicked] = useState(0);
  const spinTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const completeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const announceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (spinTimerRef.current) clearTimeout(spinTimerRef.current);
      if (completeTimerRef.current) clearTimeout(completeTimerRef.current);
      if (announceTimerRef.current) clearTimeout(announceTimerRef.current);
    },
    []
  );

  /**
   * Hand over to the thank-you screen once the crowd has had a moment to enjoy
   * the finished board.
   *
   * Every condition is re-checked inside the update, so a stale timer left over
   * from a question the operator has already moved on from simply does nothing.
   */
  const scheduleThanks = useCallback(
    (questionId: string) => {
      if (completeTimerRef.current) clearTimeout(completeTimerRef.current);
      completeTimerRef.current = setTimeout(() => {
        completeTimerRef.current = null;
        update((d) => {
          if (d.phase !== 'question') return;
          if (d.currentQuestionId !== questionId) return;
          const cq = d.questions.find((x) => x.id === questionId) ?? null;
          if (!isBoardComplete(cq)) return;
          d.phase = 'thanks';
        });
      }, BOARD_COMPLETE_MS);
    },
    [update]
  );

  const q = state ? currentQuestion(state) : null;
  const isSolo = state?.mode === 'solo';
  const team = state ? soloTeam(state) : null;
  /** Whoever the spinner can land on right now: team members in solo, the hall otherwise. */
  const spinPoolSize = isSolo
    ? (team?.members.length ?? 0)
    : (state?.audience.length ?? 0);
  const playedCount = pickedRef.current.size;

  /* ---------------------------------------------------------------- */
  /* Board                                                             */
  /* ---------------------------------------------------------------- */

  const revealSlot = useCallback(
    (index: number, opts: RevealOptions = {}) => {
      if (!state || !q) return;
      const a = q.answers[index];
      if (!a || !a.text.trim() || a.revealed) return;

      // Solo pays Team A; audience mode pays whoever is on the spot. Auto-award
      // can be switched off, in which case the anchor types scores by hand.
      const creditTo = state.autoAward ? creditTargetId(state) : null;

      const nobodyToPay = state.autoAward && !creditTo;
      const worthWarning = isSolo ? !team : state.audience.length > 0;
      if (!opts.quiet && nobodyToPay && worthWarning) {
        const ok = window.confirm(
          isSolo
            ? `No team has been set up, so these ${a.points} points will go nowhere.\n\nReveal anyway?`
            : `Nobody is on the spot, so these ${a.points} points will go to nobody.\n\nReveal anyway?`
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
          addScore(d, creditTo, da.points);
          // Ledger and reveal are written in the SAME update, so they can never
          // diverge across a reload, a remount, or the other window.
          d.creditedBy[da.id] = creditTo;
        }
      });

      fire('ding');
      // Every answer found — celebrate, then move to the thank-you screen.
      if (isBoardComplete(currentQuestion(next))) {
        fire('complete');
        scheduleThanks(q.id);
      }
    },
    [state, q, isSolo, team, update, fire, scheduleThanks]
  );

  const hideSlot = useCallback(
    (a: Answer) => {
      if (!state || !q) return;
      update((d) => {
        const dq = d.questions.find((x) => x.id === q.id);
        if (!dq) return;
        const da = dq.answers.find((x) => x.id === a.id);
        if (!da || !da.revealed) return;
        da.revealed = false;
        const creditedTo = d.creditedBy[da.id];
        if (creditedTo) addScore(d, creditedTo, -da.points);
        delete d.creditedBy[da.id];
      });
    },
    [state, q, update]
  );

  const toggleSlot = useCallback(
    (a: Answer, index: number) => {
      if (a.revealed) hideSlot(a);
      else revealSlot(index);
    },
    [hideSlot, revealSlot]
  );

  const revealAll = useCallback(() => {
    if (!state || !q) return;
    update((d) => {
      const dq = d.questions.find((x) => x.id === q.id);
      if (!dq) return;
      dq.answers.forEach((a) => {
        if (a.text.trim()) a.revealed = true;
      });
    });
    fire('complete');
    scheduleThanks(q.id);
  }, [state, q, update, fire, scheduleThanks]);

  const hideAll = useCallback(() => {
    if (!state || !q) return;
    // Refunds every credited answer as it clears, so scores always match the board.
    update((d) => {
      clearQuestionBoard(d, q.id);
    });
  }, [state, q, update]);

  /* ---------------------------------------------------------------- */
  /* Strikes                                                           */
  /* ---------------------------------------------------------------- */

  /**
   * The third strike ends the round: the projector switches to the thank-you
   * screen and the operator chooses what happens next from the control panel.
   */
  const addStrike = useCallback(() => {
    let ended = false;
    update((d) => {
      d.strikes = Math.min(MAX_STRIKES, d.strikes + 1);
      if (d.strikes >= MAX_STRIKES && d.phase === 'question') {
        d.phase = 'thanks';
        ended = true;
      }
    });
    fire('buzz');
    if (ended) {
      // Let the buzzer land before the applause, or they smear together.
      window.setTimeout(() => fire('complete'), 900);
    }
  }, [update, fire]);

  const undoStrike = useCallback(() => {
    update((d) => {
      d.strikes = Math.max(0, d.strikes - 1);
    });
  }, [update]);

  const clearStrikes = useCallback(() => {
    update((d) => {
      d.strikes = 0;
    });
  }, [update]);

  /* ---------------------------------------------------------------- */
  /* Spotlight                                                         */
  /* ---------------------------------------------------------------- */

  const spin = useCallback(() => {
    if (!state || spinTimerRef.current) return;
    if (spinPoolSize === 0 || state.spotlight.spinning) return;

    update((d) => {
      d.spotlight = { ...d.spotlight, spinning: true, n: d.spotlight.n + 1 };
    });
    fire('spin');

    spinTimerRef.current = setTimeout(() => {
      spinTimerRef.current = null;
      const chosen: string[] = [];

      update((d) => {
        if (d.mode === 'solo') {
          // Solo picks a name out of Team A. Members are plain strings, so the
          // "already played" set is keyed by name rather than id.
          const members = soloTeam(d)?.members ?? [];
          let pool = members.filter((m) => !pickedRef.current.has(m));
          if (pool.length === 0) pool = members;
          if (pool.length === 0) {
            d.spotlight = {
              playerId: null,
              memberName: null,
              spinning: false,
              n: d.spotlight.n + 1,
            };
            return;
          }
          const name = pool[Math.floor(Math.random() * pool.length)];
          chosen.push(name);
          d.spotlight = {
            playerId: null,
            memberName: name,
            spinning: false,
            n: d.spotlight.n + 1,
          };
          return;
        }

        let pool = d.audience.filter((p) => !pickedRef.current.has(p.id));
        if (pool.length === 0) pool = d.audience;
        if (pool.length === 0) {
          d.spotlight = {
            playerId: null,
            memberName: null,
            spinning: false,
            n: d.spotlight.n + 1,
          };
          return;
        }
        const pick = pool[Math.floor(Math.random() * pool.length)];
        chosen.push(pick.id);
        d.spotlight = {
          playerId: pick.id,
          memberName: null,
          spinning: false,
          n: d.spotlight.n + 1,
        };
      });

      if (chosen.length > 0) {
        // Everyone has had a turn — start a fresh cycle with this pick in it.
        if (pickedRef.current.has(chosen[0])) pickedRef.current.clear();
        pickedRef.current.add(chosen[0]);
        bumpPicked((n) => n + 1);
      }
      fire('spinstop');
    }, SPIN_MS);
  }, [state, spinPoolSize, update, fire]);

  /** Escape hatch: never let a half-finished spin lock the panel. */
  const cancelSpin = useCallback(() => {
    if (spinTimerRef.current) {
      clearTimeout(spinTimerRef.current);
      spinTimerRef.current = null;
    }
    update((d) => {
      d.spotlight = { ...d.spotlight, spinning: false, n: d.spotlight.n + 1 };
    });
  }, [update]);

  const overrideSpotlight = useCallback(
    (playerId: string) => {
      update((d) => {
        d.spotlight = {
          playerId: playerId || null,
          memberName: null,
          spinning: false,
          n: d.spotlight.n + 1,
        };
      });
      if (playerId) {
        pickedRef.current.add(playerId);
        bumpPicked((n) => n + 1);
      }
    },
    [update]
  );

  const resetPicked = useCallback(() => {
    pickedRef.current.clear();
    bumpPicked((n) => n + 1);
  }, []);

  /** Drop one person from the "already played" set — used when they are removed. */
  const forgetPicked = useCallback((key: string) => {
    pickedRef.current.delete(key);
    bumpPicked((n) => n + 1);
  }, []);

  /* ---------------------------------------------------------------- */
  /* Flow                                                              */
  /* ---------------------------------------------------------------- */

  const setPhase = useCallback(
    (p: Phase) => {
      update((d) => {
        d.phase = p;
      });
    },
    [update]
  );

  const goToQuestion = useCallback(
    (questionId: string) => {
      update((d) => loadQuestion(d, questionId));
    },
    [update]
  );

  const stepQuestion = useCallback(
    (dir: 1 | -1) => {
      if (!state) return;
      const list = questionsInRound(state, state.currentRound);
      if (list.length === 0) return;
      const idx = list.findIndex((x) => x.id === state.currentQuestionId);
      const target =
        idx === -1 ? list[0] : list[Math.min(list.length - 1, Math.max(0, idx + dir))];
      if (!target || target.id === state.currentQuestionId) return;
      goToQuestion(target.id);
    },
    [state, goToQuestion]
  );

  /**
   * Open a round: show the round-opening screen, then start playing.
   *
   * Dropping the hall straight from "thank you" into the next question gives
   * the anchor nowhere to stand. The announce screen is the beat in between.
   * Pass `announce: false` to begin immediately.
   */
  const startRound = useCallback(
    (round: number, opts: { announce?: boolean } = {}) => {
      if (!state) return;
      const announce = opts.announce !== false;
      const list = questionsInRound(state, round);

      if (announceTimerRef.current) {
        clearTimeout(announceTimerRef.current);
        announceTimerRef.current = null;
      }

      update((d) => {
        d.currentRound = round;
        d.strikes = 0;
        if (list.length === 0) {
          d.phase = 'title';
          d.announcing = false;
          return;
        }
        // The question is loaded up front so the board is already primed behind
        // the announce screen and play starts the instant it clears.
        loadQuestion(d, list[0].id);
        d.phase = announce ? 'roundbreak' : 'question';
        d.announcing = announce;
      });

      pickedRef.current.clear();
      bumpPicked((n) => n + 1);

      if (announce && list.length > 0) {
        announceTimerRef.current = setTimeout(() => {
          announceTimerRef.current = null;
          update((d) => {
            // Only take over if the operator has not moved on in the meantime.
            if (!d.announcing || d.phase !== 'roundbreak') return;
            if (d.currentRound !== round) return;
            d.phase = 'question';
            d.announcing = false;
          });
        }, ROUND_ANNOUNCE_MS);
      }
    },
    [state, update]
  );

  /** Skip the rest of the round-opening screen and play now. */
  const beginRoundNow = useCallback(() => {
    if (announceTimerRef.current) {
      clearTimeout(announceTimerRef.current);
      announceTimerRef.current = null;
    }
    update((d) => {
      d.announcing = false;
      d.phase = 'question';
    });
  }, [update]);

  /**
   * Stay on the round-opening screen indefinitely — for when the anchor needs
   * longer than the countdown allows. Cancels the auto-start; the operator then
   * begins play by hand.
   */
  const holdRound = useCallback(() => {
    if (announceTimerRef.current) {
      clearTimeout(announceTimerRef.current);
      announceTimerRef.current = null;
    }
    update((d) => {
      d.announcing = false;
      d.phase = 'roundbreak';
    });
  }, [update]);

  /**
   * The way out, from any phase: the projector goes black and stays there.
   *
   * It clears `announcing` as well as the phase because the round-opening
   * countdown is a timer inside whichever window started the round. The other
   * window cannot reach that timer, but it can flip the shared flag the timer
   * checks before it fires — so blacking out from the projector really does
   * stop a countdown that the control panel is running, and vice versa.
   */
  const endShow = useCallback(() => {
    if (announceTimerRef.current) {
      clearTimeout(announceTimerRef.current);
      announceTimerRef.current = null;
    }
    update((d) => {
      d.announcing = false;
      d.phase = 'blackout';
    });
  }, [update]);

  const stepRound = useCallback(
    (dir: 1 | -1) => {
      if (!state) return;
      const rounds = activeRounds(state);
      if (rounds.length === 0) return;
      // By round number rather than by list position, so this agrees with the
      // NEXT ROUND controls even when the current round has no questions of its
      // own and is therefore absent from the list.
      const target =
        dir === 1
          ? (rounds.find((r) => r > state.currentRound) ?? rounds[rounds.length - 1])
          : ([...rounds].reverse().find((r) => r < state.currentRound) ?? rounds[0]);
      // Goes through startRound so every route into a round — the Flow panel,
      // the thank-you screen, the board's corner button — opens the same way.
      startRound(target);
    },
    [state, startRound]
  );

  return {
    state,
    update,
    fire,
    replace,
    q,
    isSolo,
    team,
    spinPoolSize,
    playedCount,
    pickedTick,
    pickedRef,
    revealSlot,
    hideSlot,
    toggleSlot,
    revealAll,
    hideAll,
    addStrike,
    undoStrike,
    clearStrikes,
    spin,
    cancelSpin,
    overrideSpotlight,
    resetPicked,
    forgetPicked,
    setPhase,
    goToQuestion,
    stepQuestion,
    stepRound,
    startRound,
    beginRoundNow,
    holdRound,
    endShow,
  };
}

/**
 * The shared shortcut map, usable from either window.
 *
 * `guardTyping` stops a shortcut firing while the operator is typing a score or
 * a team member's name into an input.
 */
export function handleGameKey(
  e: KeyboardEvent,
  actions: ReturnType<typeof useGameActions>,
  opts: { quiet?: boolean } = {}
): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;

  const el = document.activeElement as HTMLElement | null;
  if (el) {
    const tag = el.tagName;
    if (
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      el.isContentEditable
    ) {
      return false;
    }
  }

  if (e.key >= '1' && e.key <= '8') {
    actions.revealSlot(Number(e.key) - 1, { quiet: opts.quiet });
    return true;
  }

  switch (e.key) {
    case 'x':
    case 'X':
      actions.addStrike();
      return true;
    case 'z':
    case 'Z':
      actions.undoStrike();
      return true;
    case ' ':
      e.preventDefault();
      actions.spin();
      return true;
    case 'ArrowRight':
      actions.stepQuestion(1);
      return true;
    case 'ArrowLeft':
      actions.stepQuestion(-1);
      return true;
    case 'r':
    case 'R':
      actions.revealAll();
      return true;
    case 'b':
    case 'B':
      actions.endShow();
      return true;
    case 'Escape':
      // Only ours while the projector is black. Everywhere else Escape belongs
      // to the browser — swallowing it would trap the operator in fullscreen.
      if (actions.state?.phase !== 'blackout') return false;
      actions.setPhase('title');
      return true;
    default:
      return false;
  }
}
