/**
 * Core game types for JECRC FRENZY.
 *
 * Design notes:
 *  - The board total is never stored; it is derived from revealed answers so it
 *    can never drift out of sync with the board.
 *  - `rev` increments on every write. Receivers of a sync message ignore any
 *    payload whose rev is not newer than what they already hold, which kills
 *    both echo loops and out-of-order localStorage events.
 */

export type Answer = {
  id: string;
  text: string;
  points: number;
  revealed: boolean;
};

export type Question = {
  id: string;
  round: number;
  text: string;
  answers: Answer[];
};

/** A person from the audience. Uploaded by the tech team; no teams anywhere. */
export type Player = {
  id: string;
  name: string;
  /** Free text shown under the name: branch, section, roll no — whatever they upload. */
  detail: string;
  score: number;
};

export type Phase =
  | 'title'
  | 'question'
  | 'roundbreak'
  /** Reached automatically on the third strike. */
  | 'thanks'
  /**
   * The end of the show: the projector goes to plain black and stays there.
   * Escape is the way out, from either window.
   */
  | 'blackout';

/**
 * How a round is played.
 *
 *  audience — the anchor spins and the app picks a random person from the whole
 *             uploaded list; every individual keeps their own score.
 *  solo     — a single team ("Team A") whose members the anchor types in by
 *             hand; one score for the team.
 *
 * 'team' (Team A vs Team B) is the next mode; the shape below already supports
 * more than one team so adding it does not require another migration.
 */
export type GameMode = 'audience' | 'solo';

export type Team = {
  id: string;
  name: string;
  /** Names typed by the anchor. Not linked to the audience list. */
  members: string[];
  score: number;
};

export type SoundKind =
  | 'ding'
  | 'buzz'
  | 'spin'
  | 'spinstop'
  | 'complete'
  | 'fanfare';

/** Bump `n` to fire a sound on the projector window. */
export type SoundEvent = {
  n: number;
  kind: SoundKind;
};

export type Settings = {
  eventTitle: string;
  eventSubtitle: string;
  totalRounds: number;
  /** How many answers a board shows. The spec is 8. */
  answersPerQuestion: number;
  /** Cap on members per team. 5 by default; adjustable. */
  maxTeamMembers: number;
  /**
   * The one round that gets its own entrance and its own punchline — built for
   * the student council. All of the wording is editable, because the joke has
   * to fit the crowd in the room.
   */
  special: SpecialRound;
};

export type SpecialRound = {
  /** Which round number is the special one. null = no special round. */
  round: number | null;
  /** Shown wherever a round is named, in place of "Round 4". */
  label: string;
  /** The big line that animates in when the round opens. */
  callout: string;
  /** Smaller line under the callout. */
  subCallout: string;
  /** The deliberately anticlimactic line when the round ends, win or lose. */
  endingLine: string;
};

export type Spotlight = {
  playerId: string | null;
  /** Solo mode: the chosen team member's name, since members are plain strings. */
  memberName: string | null;
  spinning: boolean;
  /** Bump to re-trigger the spin animation on the board window. */
  n: number;
};

export type GameState = {
  version: number;
  rev: number;
  settings: Settings;
  questions: Question[];
  audience: Player[];
  phase: Phase;
  currentRound: number;
  currentQuestionId: string | null;
  strikes: number;
  spotlight: Spotlight;
  sound: SoundEvent;
  /**
   * True while the round-opening screen is counting down. It is what tells the
   * projector to show a countdown rather than a static "get ready" card, and it
   * clears itself the moment play begins.
   */
  announcing: boolean;
  mode: GameMode;
  /** Solo uses teams[0] only. Team mode will use teams[0] and teams[1]. */
  teams: Team[];
  /** Solo/team: revealing an answer adds its points to the team automatically. */
  autoAward: boolean;
  /**
   * answerId -> playerId, written in the same update() that flips `revealed`.
   * Keeping the ledger in shared state (rather than a window-local ref) is what
   * makes un-revealing able to refund the right person after a reload, a
   * navigation away from the control panel, or a move between questions.
   */
  creditedBy: Record<string, string>;
};

export const ANSWERS_PER_QUESTION = 8;
export const MAX_STRIKES = 3;
export const DEFAULT_MAX_TEAM_MEMBERS = 5;

let idCounter = 0;

/** Collision-resistant id that does not rely on crypto (works in every browser). */
export function makeId(prefix = 'id'): string {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

export function emptyAnswer(): Answer {
  return { id: makeId('a'), text: '', points: 0, revealed: false };
}

export function emptyQuestion(round = 1): Question {
  return {
    id: makeId('q'),
    round,
    text: '',
    answers: Array.from({ length: ANSWERS_PER_QUESTION }, emptyAnswer),
  };
}

export function defaultState(): GameState {
  return {
    version: 1,
    rev: 0,
    settings: {
      eventTitle: 'JECRC FRENZY',
      eventSubtitle: '',
      totalRounds: 5,
      answersPerQuestion: ANSWERS_PER_QUESTION,
      maxTeamMembers: DEFAULT_MAX_TEAM_MEMBERS,
      special: {
        round: null,
        label: 'SPECIAL ROUND',
        callout: 'YOUR TURN, BLACK T-SHIRTS',
        subCallout: 'Student Council',
        endingLine: 'NO REWARDS GUYS',
      },
    },
    questions: [],
    audience: [],
    phase: 'title',
    currentRound: 1,
    currentQuestionId: null,
    strikes: 0,
    spotlight: { playerId: null, memberName: null, spinning: false, n: 0 },
    sound: { n: 0, kind: 'ding' },
    creditedBy: {},
    announcing: false,
    mode: 'audience',
    teams: [],
    autoAward: true,
  };
}

export function makeTeam(name: string): Team {
  return { id: makeId('t'), name, members: [], score: 0 };
}

/** Solo mode plays with a single team; this is it. */
export function soloTeam(state: GameState): Team | null {
  return state.teams[0] ?? null;
}

/**
 * Whoever should receive points right now.
 *
 * In audience mode that is the spotlit person; in solo mode it is Team A. Both
 * live in the same `creditedBy` ledger, keyed by answer id, so one refund path
 * serves both.
 */
export function creditTargetId(state: GameState): string | null {
  if (state.mode === 'solo') return soloTeam(state)?.id ?? null;
  return state.spotlight.playerId;
}

/** Adds points to a player or a team, whichever the id belongs to. */
export function addScore(state: GameState, targetId: string, delta: number): void {
  const team = state.teams.find((t) => t.id === targetId);
  if (team) {
    team.score = Math.max(0, team.score + delta);
    return;
  }
  const player = state.audience.find((p) => p.id === targetId);
  if (player) player.score = Math.max(0, player.score + delta);
}

/**
 * Un-reveals every answer of a question and hands back the points to whoever
 * was credited for them. Every path that clears a board — moving question,
 * changing round, "Hide all" — must go through this, otherwise points stay on
 * the scoreboard while the tile goes dark and the answer can be paid twice.
 */
export function clearQuestionBoard(state: GameState, questionId: string): void {
  const q = state.questions.find((item) => item.id === questionId);
  if (!q) return;
  for (const a of q.answers) {
    if (!a.revealed) continue;
    a.revealed = false;
    const targetId = state.creditedBy[a.id];
    if (targetId) addScore(state, targetId, -a.points);
    delete state.creditedBy[a.id];
  }
}

/* ------------------------------------------------------------------ */
/* Derived helpers — shared by every screen so the maths lives in one place */
/* ------------------------------------------------------------------ */

export function questionsInRound(state: GameState, round: number): Question[] {
  return state.questions.filter((q) => q.round === round);
}

export function currentQuestion(state: GameState): Question | null {
  if (!state.currentQuestionId) return null;
  return state.questions.find((q) => q.id === state.currentQuestionId) ?? null;
}

/** Points currently on the board = sum of revealed answers for the live question. */
export function boardTotal(state: GameState): number {
  const q = currentQuestion(state);
  if (!q) return 0;
  return q.answers.reduce((sum, a) => (a.revealed ? sum + a.points : sum), 0);
}

/** A board is "cleared" once every non-empty answer has been flipped. */
export function isBoardComplete(q: Question | null): boolean {
  if (!q) return false;
  const real = q.answers.filter((a) => a.text.trim() !== '');
  return real.length > 0 && real.every((a) => a.revealed);
}

export function playerById(state: GameState, id: string | null): Player | null {
  if (!id) return null;
  return state.audience.find((p) => p.id === id) ?? null;
}

/**
 * Trades the places of two questions.
 *
 * A swap keeps every round exactly the size it was, which is why it is the only
 * move drag makes: no question can wander into another round, and no round can
 * quietly gain or lose one. Questions in different rounds are refused for that
 * reason, not because the array could not take it.
 */
export function swapQuestions(questions: Question[], aId: string, bId: string): void {
  if (aId === bId) return;
  const i = questions.findIndex((q) => q.id === aId);
  const j = questions.findIndex((q) => q.id === bId);
  if (i < 0 || j < 0) return;
  if (questions[i].round !== questions[j].round) return;
  const held = questions[i];
  questions[i] = questions[j];
  questions[j] = held;
}

/**
 * Moves a question one place in the running order.
 *
 * Inside a round it trades places with its neighbour. At the edge of a round it
 * steps into the round next door — up lands at the end of the round above, down
 * at the start of the round below. That is what keeps the arrows alive: a round
 * holding a single question would otherwise have both of its arrows dead, which
 * looks like the controls are broken rather than at a boundary.
 *
 * Returns false when there was genuinely nowhere to go, i.e. the question is
 * already first or last in the whole show.
 */
export function nudgeQuestion(questions: Question[], id: string, dir: -1 | 1): boolean {
  const i = questions.findIndex((q) => q.id === id);
  if (i < 0) return false;
  const round = questions[i].round;

  const sameRound = questions.filter((q) => q.round === round);
  const neighbour = sameRound[sameRound.findIndex((q) => q.id === id) + dir];
  if (neighbour) {
    swapQuestions(questions, id, neighbour.id);
    return true;
  }

  // Read the rounds before the move, while this question still counts towards
  // them — otherwise a round holding only this one vanishes mid-calculation.
  const rounds = [...new Set(questions.map((q) => q.round))].sort((a, b) => a - b);
  const target = rounds[rounds.indexOf(round) + dir];
  if (target === undefined) return false;

  const [held] = questions.splice(i, 1);
  held.round = target;

  let at: number;
  if (dir === -1) {
    // Last place in the round above.
    at = questions.length;
    for (let k = questions.length - 1; k >= 0; k -= 1) {
      if (questions[k].round === target) {
        at = k + 1;
        break;
      }
    }
  } else {
    // First place in the round below.
    at = questions.length;
    for (let k = 0; k < questions.length; k += 1) {
      if (questions[k].round === target) {
        at = k;
        break;
      }
    }
  }
  questions.splice(at, 0, held);
  return true;
}

export function isSpecialRound(state: GameState, round: number): boolean {
  const s = state.settings.special;
  return s.round !== null && s.round === round;
}

/** "SPECIAL ROUND" or "Round 3" — use everywhere a round is named. */
export function roundLabel(state: GameState, round: number): string {
  return isSpecialRound(state, round)
    ? state.settings.special.label || 'SPECIAL ROUND'
    : `Round ${round}`;
}

/** Every round that actually has questions, in order. */
export function activeRounds(state: GameState): number[] {
  const set = new Set(state.questions.map((q) => q.round));
  return [...set].sort((a, b) => a - b);
}

/**
 * The next round with questions in it after `round`, or null when there is
 * none — which is what every NEXT ROUND control is asking.
 *
 * "The first active round numbered above this one", not "one place further
 * along the list". The two only agree while the current round is itself in the
 * list, and it is not always: a round whose last question was deleted, or one
 * opened by number from the flow panel, is absent from it. Index arithmetic
 * there fell through to the first round, so the thank-you screen offered to go
 * "next" to Round 1 in the middle of the show.
 */
export function nextRoundAfter(state: GameState, round: number): number | null {
  return activeRounds(state).find((r) => r > round) ?? null;
}
