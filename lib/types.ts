/**
 * Core game types for JECRC FEUD.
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
  | 'leaderboard'
  | 'winner';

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
};

export type Spotlight = {
  playerId: string | null;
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
   * answerId -> playerId, written in the same update() that flips `revealed`.
   * Keeping the ledger in shared state (rather than a window-local ref) is what
   * makes un-revealing able to refund the right person after a reload, a
   * navigation away from the control panel, or a move between questions.
   */
  creditedBy: Record<string, string>;
};

export const ANSWERS_PER_QUESTION = 8;
export const MAX_STRIKES = 3;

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
      eventTitle: 'JECRC FEUD',
      eventSubtitle: "Fresher's Party",
      totalRounds: 3,
      answersPerQuestion: ANSWERS_PER_QUESTION,
    },
    questions: [],
    audience: [],
    phase: 'title',
    currentRound: 1,
    currentQuestionId: null,
    strikes: 0,
    spotlight: { playerId: null, spinning: false, n: 0 },
    sound: { n: 0, kind: 'ding' },
    creditedBy: {},
  };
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
    const playerId = state.creditedBy[a.id];
    if (playerId) {
      const p = state.audience.find((x) => x.id === playerId);
      if (p) p.score = Math.max(0, p.score - a.points);
    }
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

export function leaderboard(state: GameState): Player[] {
  return [...state.audience]
    .filter((p) => p.score > 0)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

/** Every round that actually has questions, in order. */
export function activeRounds(state: GameState): number[] {
  const set = new Set(state.questions.map((q) => q.round));
  return [...set].sort((a, b) => a - b);
}
