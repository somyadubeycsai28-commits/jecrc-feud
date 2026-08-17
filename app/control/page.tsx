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
 * Every action lives in lib/actions.ts and is shared with the projector window,
 * because a key press only ever reaches the window that has focus — the operator
 * must be able to drive the game from either screen, and two copies of the
 * scoring logic would drift apart.
 */

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { handleGameKey, loadQuestion, useGameActions } from '@/lib/actions';
import { playSound, setVolume, unlockAudio } from '@/lib/sound';
import {
  ANSWERS_PER_QUESTION,
  DEFAULT_MAX_TEAM_MEMBERS,
  MAX_STRIKES,
  activeRounds,
  boardTotal,
  isBoardComplete,
  makeTeam,
  nextRoundAfter,
  playerById,
  questionsInRound,
  roundLabel,
  type GameMode,
  type Phase,
} from '@/lib/types';

const PHASES: { id: Phase; label: string }[] = [
  { id: 'title', label: 'Title' },
  { id: 'question', label: 'Question' },
  { id: 'roundbreak', label: 'Round break' },
  { id: 'thanks', label: 'Thank you' },
  { id: 'blackout', label: 'Black screen' },
];

const STRIKE_SLOTS = Array.from({ length: MAX_STRIKES }, (_, i) => `strike-${i}`);

export default function ControlPage() {
  // Every game action comes from the shared module, so the control panel and
  // the projector window can never drift apart in how they score or navigate.
  const actions = useGameActions();
  const {
    state,
    update,
    q,
    isSolo,
    team,
    spinPoolSize,
    playedCount,
    pickedRef,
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
  } = actions;

  /** Raw text of a score box while it is being typed, so backspace works. */
  const [scoreDraft, setScoreDraft] = useState<Record<string, string>>({});
  /** Name being typed into the solo team member box. */
  const [memberDraft, setMemberDraft] = useState('');
  const [teamScoreDraft, setTeamScoreDraft] = useState<string | null>(null);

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

  /* ---------------------------------------------------------------- */
  /* Actions                                                           */
  /* ---------------------------------------------------------------- */

  const spotlitId =
    state && !state.spotlight.spinning ? state.spotlight.playerId : null;
  const maxMembers = state?.settings.maxTeamMembers ?? DEFAULT_MAX_TEAM_MEMBERS;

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

  /**
   * End the show: the projector goes to plain black and stays there.
   *
   * Confirmed rather than instant, because the hall sees it the moment it is
   * clicked and hitting it mid-round would kill a live board. Escape on either
   * window brings the title card back, so it is recoverable either way.
   *
   * `quiet` drops the dialog for the exits offered between rounds — on the
   * round-opening screen and on the thank-you screen. Nothing is live at either
   * moment, so there is nothing to lose and nothing worth interrupting the
   * operator for; the confirm only survives where a running board would die.
   */
  function goBlack(opts: { quiet?: boolean } = {}): void {
    if (!state || state.phase === 'blackout') return;
    if (!opts.quiet) {
      const ok = window.confirm(
        'Black out the projector and end the show?\n\nPress Escape on either window to bring it back.'
      );
      if (!ok) return;
    }
    endShow();
  }

  /* ---------------------------------------------------------------- */
  /* Game mode: SOLO (one team) vs AUDIENCE (random person)            */
  /* ---------------------------------------------------------------- */

  /**
   * Picking a mode also starts the round, which is what the anchor asked for:
   * one button, and the game is running.
   */
  function startMode(mode: GameMode): void {
    update((d) => {
      d.mode = mode;
      if (mode === 'solo' && d.teams.length === 0) d.teams = [makeTeam('Team A')];
      d.spotlight = {
        playerId: null,
        memberName: null,
        spinning: false,
        n: d.spotlight.n + 1,
      };
      d.strikes = 0;
      const list = questionsInRound(d, d.currentRound);
      const first = list[0] ?? d.questions[0];
      if (first) {
        loadQuestion(d, first.id);
        d.phase = 'question';
      } else {
        d.phase = 'title';
      }
    });
    resetPicked();
  }

  function addMember(): void {
    const name = memberDraft.trim();
    if (!name) return;
    update((d) => {
      if (d.teams.length === 0) d.teams = [makeTeam('Team A')];
      const t = d.teams[0];
      if (t.members.length >= d.settings.maxTeamMembers) return;
      if (t.members.some((m) => m.toLowerCase() === name.toLowerCase())) return;
      t.members.push(name);
    });
    setMemberDraft('');
  }

  function removeMember(name: string): void {
    update((d) => {
      const t = d.teams[0];
      if (!t) return;
      t.members = t.members.filter((m) => m !== name);
    });
    forgetPicked(name);
  }

  function renameTeam(name: string): void {
    update((d) => {
      if (d.teams.length === 0) d.teams = [makeTeam('Team A')];
      d.teams[0].name = name;
    });
  }

  function nudgeTeamScore(delta: number): void {
    update((d) => {
      const t = d.teams[0];
      if (t) t.score = Math.max(0, t.score + delta);
    });
  }

  function setTeamScore(value: number): void {
    update((d) => {
      const t = d.teams[0];
      if (t) t.score = Math.max(0, Math.round(value));
    });
  }

  /* ---------------------------------------------------------------- */
  /* Keyboard — registered once, kept fresh through a ref              */
  /* ---------------------------------------------------------------- */

  const onKeyRef = useRef<(e: KeyboardEvent) => void>(() => {});

  onKeyRef.current = (e: KeyboardEvent) => {
    if (!state || state.questions.length === 0) return;
    // One shared shortcut map, so the control panel and the projector window
    // can never disagree about what a key does.
    handleGameKey(e, actions);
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
        <small>JECRC Frenzy &middot; operator panel</small>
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
  /** The round after this one, or null when this is the last with questions. */
  const nextRoundNum = nextRoundAfter(state, state.currentRound);
  const total = boardTotal(state);
  const spot = playerById(state, state.spotlight.playerId);
  const complete = isBoardComplete(q);

  const slots = Array.from(
    { length: ANSWERS_PER_QUESTION },
    (_, i) => q?.answers[i] ?? null
  );

  return (
    <main className="app-shell">
      {head}

      {/*
        The operator cannot see the projector from where they sit, so spell out
        exactly what the hall is looking at right now. Without this, a board
        parked on the title screen reads as "broken" rather than "not started".
      */}
      <div
        className={`notice ${state.phase === 'question' ? 'notice-ok' : 'notice-warn'}`}
        style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}
      >
        <span style={{ letterSpacing: '0.18em', fontSize: 11, fontWeight: 800 }}>
          AUDIENCE IS SEEING
        </span>
        <b style={{ fontSize: 16 }}>
          {state.phase === 'title' && 'The title screen'}
          {state.phase === 'question' &&
            (q ? `Question ${posIdx >= 0 ? posIdx + 1 : '?'} — the board` : 'The board (no question loaded)')}
          {state.phase === 'roundbreak' &&
            (state.announcing
              ? `${roundLabel(state, state.currentRound).toUpperCase()} countdown — play starts in a moment`
              : `${roundLabel(state, state.currentRound)} break screen`)}
          {state.phase === 'thanks' && 'THANK YOU FOR PLAYING — three strikes'}
          {state.phase === 'blackout' && 'Black — the show is over (Esc to bring it back)'}
        </b>
        {state.phase === 'title' && (
          <span className="spacer" style={{ minWidth: 8 }}>
            <span className="muted" style={{ fontWeight: 600 }}>
              &mdash; press SOLO or AUDIENCE below to start the round
            </span>
          </span>
        )}
      </div>

      {/* The round-opening screen is counting down on the projector. */}
      {state.announcing && state.phase === 'roundbreak' && (
        <div className="panel" style={{ marginBottom: 16, borderColor: 'var(--gold)' }}>
          <div className="panel-title">
            <span>{roundLabel(state, state.currentRound)} is about to start</span>
            <span className="tag tag-ok">Countdown on the projector</span>
          </div>
          <p className="hint" style={{ marginBottom: 12 }}>
            Play begins on its own. Introduce the round now, or skip straight in.
          </p>
          <div className="row">
            <button type="button" className="btn btn-gold" onClick={beginRoundNow}>
              Start playing now
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={holdRound}
            >
              Hold on this screen
            </button>
            {/* The same escape the projector offers, for the operator who is
                sitting here rather than standing at the screen. */}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => goBlack({ quiet: true })}
            >
              Escape &rarr; black screen
            </button>
          </div>
        </div>
      )}

      {/*
        Three strikes ended the round. The hall is looking at THANK YOU FOR
        PLAYING, so every way forward is gathered here in one place rather than
        scattered across the panel.
      */}
      {state.phase === 'thanks' && (
        <div className="panel" style={{ marginBottom: 16, borderColor: 'var(--gold)' }}>
          <div className="panel-title">
            <span>
              {state.strikes >= MAX_STRIKES
                ? 'Three strikes — what next?'
                : 'Board cleared — what next?'}
            </span>
            <span className="tag tag-warn">Board is showing THANK YOU FOR PLAYING</span>
          </div>

          {/* The one action the operator wants 90% of the time. */}
          <div className="row" style={{ marginBottom: 12 }}>
            {nextRoundNum !== null ? (
              <>
                <button
                  type="button"
                  className="btn btn-gold btn-lg"
                  onClick={() => startRound(nextRoundNum)}
                >
                  NEXT ROUND &rarr; {roundLabel(state, nextRoundNum)}
                </button>
                {/* Stopping early is a real outcome, not only running out of
                    rounds — the projector offers the same exit here. */}
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => goBlack({ quiet: true })}
                >
                  Exit
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn btn-gold btn-lg"
                onClick={() => goBlack({ quiet: true })}
              >
                THAT WAS THE LAST ROUND &rarr; Black screen
              </button>
            )}
          </div>

          <p className="hint" style={{ marginBottom: 12 }}>
            {nextRoundNum === null
              ? `No round above ${roundLabel(state, state.currentRound)} has any questions in it, so there is no NEXT ROUND to offer — add questions to a later round in Admin if the show is meant to carry on. Any round can still be started by hand:`
              : 'Or jump to any round, or go back into the question that just ended.'}
          </p>

          <div className="row">
            {rounds.map((r) => (
              <button
                key={`start-round-${r}`}
                type="button"
                className={`btn ${r === state.currentRound ? 'btn-ghost' : 'btn-gold'}`}
                onClick={() => startRound(r)}
              >
                {r === state.currentRound
                  ? `Replay ${roundLabel(state, r)}`
                  : `Start ${roundLabel(state, r)}`}
              </button>
            ))}
          </div>

          <div className="row" style={{ marginTop: 10 }}>
            <button
              type="button"
              className="btn btn-blue btn-sm"
              onClick={() => {
                clearStrikes();
                setPhase('question');
              }}
            >
              {state.strikes >= MAX_STRIKES
                ? 'Back to the question (clears strikes)'
                : 'Back to the board'}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => goBlack({ quiet: true })}
            >
              Black screen
            </button>
          </div>
        </div>
      )}

      {/* --- START A ROUND: pick the mode, and the round begins --- */}
      <div className="panel" style={{ marginBottom: 16 }}>
        <div className="panel-title">
          <span>Start a round</span>
          <span className={isSolo ? 'tag tag-ok' : 'tag tag-warn'}>
            {isSolo ? 'SOLO — one team' : 'AUDIENCE — random person'}
          </span>
        </div>
        <div className="row">
          <button
            type="button"
            className={`btn btn-lg ${isSolo ? 'btn-gold' : 'btn-ghost'}`}
            onClick={() => startMode('solo')}
          >
            SOLO
          </button>
          <button
            type="button"
            className={`btn btn-lg ${!isSolo ? 'btn-gold' : 'btn-ghost'}`}
            onClick={() => startMode('audience')}
          >
            AUDIENCE
          </button>
          <button type="button" className="btn btn-lg btn-ghost" disabled title="Not built yet">
            TEAM (soon)
          </button>
        </div>
        <p className="hint" style={{ marginTop: 10 }}>
          {isSolo ? (
            <>
              <b>Solo:</b> one team plays the board. Type the members below; SPIN picks
              which of them answers next, and every correct answer adds to the team score.
            </>
          ) : (
            <>
              <b>Audience:</b> SPIN picks a random person from the whole uploaded list and
              each person keeps their own score.
            </>
          )}{' '}
          Pressing either button reloads the first question of Round {state.currentRound} and
          starts the round.
        </p>
      </div>

      {/* --- SOLO TEAM SETUP --- */}
      {isSolo && (
        <div className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-title">
            <span>{team?.name ?? 'Team A'}</span>
            <span className={(team?.members.length ?? 0) > 0 ? 'tag tag-ok' : 'tag tag-bad'}>
              {team?.members.length ?? 0} of {maxMembers} members
            </span>
          </div>

          <div className="grid-2">
            <div>
              <label className="field">
                <span>Team name</span>
                <input
                  className="input"
                  value={team?.name ?? 'Team A'}
                  onChange={(e) => renameTeam(e.target.value)}
                />
              </label>

              <label className="field">
                <span>Add a member</span>
                <div className="row" style={{ flexWrap: 'nowrap' }}>
                  <input
                    className="input"
                    placeholder="Type a name, press Enter"
                    value={memberDraft}
                    onChange={(e) => setMemberDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addMember();
                      }
                    }}
                    disabled={(team?.members.length ?? 0) >= maxMembers}
                  />
                  <button
                    type="button"
                    className="btn btn-blue"
                    onClick={addMember}
                    disabled={
                      !memberDraft.trim() || (team?.members.length ?? 0) >= maxMembers
                    }
                  >
                    Add
                  </button>
                </div>
              </label>

              {(team?.members.length ?? 0) >= maxMembers && (
                <p className="hint">
                  Team is full. Raise the limit in Admin &rarr; Settings, or remove someone.
                </p>
              )}

              {(team?.members.length ?? 0) === 0 && (
                <div className="notice notice-warn">
                  No members yet. Type at least one name, or SPIN will have nobody to pick.
                </div>
              )}
            </div>

            <div>
              <div className="field">
                <span>Members</span>
                {team && team.members.length > 0 ? (
                  <div className="scroll-y" style={{ maxHeight: 200 }}>
                    {team.members.map((m) => (
                      <div className="q-row" key={m} style={{ marginBottom: 6 }}>
                        <span className="q-badge">
                          {pickedRef.current.has(m) ? 'PLAYED' : 'READY'}
                        </span>
                        <div className="q-text">{m}</div>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => removeMember(m)}
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="empty-note" style={{ padding: 16 }}>
                    Nobody added yet.
                  </p>
                )}
              </div>

              <div className="field">
                <span>Team score</span>
                <div className="row" style={{ flexWrap: 'nowrap' }}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => nudgeTeamScore(-10)}
                  >
                    &minus;10
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => nudgeTeamScore(-5)}
                  >
                    &minus;5
                  </button>
                  <input
                    className="input input-sm mono"
                    style={{ maxWidth: 90, textAlign: 'center' }}
                    inputMode="numeric"
                    value={teamScoreDraft ?? String(team?.score ?? 0)}
                    onChange={(e) => setTeamScoreDraft(e.target.value)}
                    onBlur={() => {
                      if (teamScoreDraft !== null) {
                        const n = Number(teamScoreDraft);
                        if (Number.isFinite(n)) setTeamScore(n);
                        setTeamScoreDraft(null);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => nudgeTeamScore(5)}
                  >
                    +5
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => nudgeTeamScore(10)}
                  >
                    +10
                  </button>
                </div>
              </div>

              <button
                type="button"
                className={`btn btn-sm ${state.autoAward ? 'btn-green' : 'btn-ghost'}`}
                onClick={() =>
                  update((d) => {
                    d.autoAward = !d.autoAward;
                  })
                }
              >
                {state.autoAward ? 'Auto points: ON' : 'Auto points: OFF (type by hand)'}
              </button>
            </div>
          </div>
        </div>
      )}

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
                {playedCount} of {spinPoolSize} played
              </span>
            </div>

            {spinPoolSize === 0 ? (
              <div className="notice notice-warn" style={{ marginBottom: 0 }}>
                {isSolo ? (
                  <>
                    <b>{team?.name ?? 'Team A'}</b> has no members yet. Add names in the
                    team panel above before spinning.
                  </>
                ) : (
                  <>
                    No audience list uploaded. Add names in <b>Admin</b> before spinning.
                  </>
                )}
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
                  <span className="q-badge">
                    {isSolo ? (team?.score ?? 0) : (spot?.score ?? 0)}
                  </span>
                  <div>
                    <div className="q-text" style={{ fontSize: 16 }}>
                      {state.spotlight.spinning
                        ? 'Picking someone…'
                        : isSolo
                          ? (state.spotlight.memberName ?? 'Nobody on the spot')
                          : (spot?.name ?? 'Nobody on the spot')}
                    </div>
                    <div className="q-meta">
                      {state.spotlight.spinning
                        ? 'The board is shuffling names'
                        : isSolo
                          ? state.spotlight.memberName
                            ? `Answering for ${team?.name ?? 'Team A'}`
                            : 'Press SPIN to pick a team member'
                          : spot
                            ? spot.detail || 'One guess, then spin again'
                            : 'Press SPIN or pick someone below'}
                    </div>
                  </div>
                  <span />
                </div>

                <div className="row">
                  {/* Solo scores belong to the team, so these per-person nudges
                      only make sense in audience mode. The team's own +/- and
                      type-in box live in the team panel above. */}
                  {!isSolo && (
                    <>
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
                    </>
                  )}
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

                {!isSolo && (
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
                )}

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
                disabled={rounds.length === 0 || rounds[0] >= state.currentRound}
              >
                &larr; Previous round
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => stepRound(1)}
                disabled={nextRoundNum === null}
              >
                Next round &rarr;
              </button>
            </div>

            <div className="row" style={{ marginTop: 14 }}>
              {state.phase === 'blackout' ? (
                <button
                  type="button"
                  className="btn btn-gold btn-sm"
                  onClick={() => setPhase('title')}
                >
                  Leave the black screen (Esc)
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-gold btn-sm"
                  onClick={() => goBlack()}
                >
                  Black screen &mdash; end the show
                </button>
              )}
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
            <span className="kbd">B</span> black screen
          </span>
          <span className="hint">
            <span className="kbd">Esc</span> leave the black screen
          </span>
        </div>
      </div>
    </main>
  );
}
