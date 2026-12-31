import { TalkItOutGateState } from '@/types/writing';

export const TALK_IT_OUT_GATE_LS_KEY = 'solis_talk_it_out_gate_v1';
export const DEFAULT_WRITE_TO_UNLOCK_WORDS = 75;
export const GATE_COOLDOWN_MS = 2 * 60 * 60 * 1000; // 2 hours automatic reset

export function getLocalDateKey(nowMs: number = Date.now()): string {
  const d = new Date(nowMs);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function countDraftWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const matches = trimmed.match(/\S+/g);
  return matches ? matches.length : 0;
}

export function createUnlockedGateState(nowMs: number = Date.now()): TalkItOutGateState {
  return {
    locked: false,
    lockedAt: 0,
    lockedDateKey: getLocalDateKey(nowMs),
    requiredWords: DEFAULT_WRITE_TO_UNLOCK_WORDS,
    earnedWords: 0,
    lastObservedWordCount: 0,
  };
}

export function loadTalkItOutGateState(nowMs: number = Date.now()): TalkItOutGateState {
  if (typeof window === 'undefined') return createUnlockedGateState(nowMs);
  try {
    const raw = window.localStorage.getItem(TALK_IT_OUT_GATE_LS_KEY);
    if (!raw) return createUnlockedGateState(nowMs);
    const parsed = JSON.parse(raw) as Partial<TalkItOutGateState>;
    const normalized: TalkItOutGateState = {
      locked: Boolean(parsed.locked),
      lockedAt: typeof parsed.lockedAt === 'number' ? parsed.lockedAt : 0,
      lockedDateKey:
        typeof parsed.lockedDateKey === 'string' && parsed.lockedDateKey
          ? parsed.lockedDateKey
          : getLocalDateKey(nowMs),
      requiredWords:
        typeof parsed.requiredWords === 'number' && parsed.requiredWords > 0
          ? parsed.requiredWords
          : DEFAULT_WRITE_TO_UNLOCK_WORDS,
      earnedWords: typeof parsed.earnedWords === 'number' && parsed.earnedWords >= 0 ? parsed.earnedWords : 0,
      lastObservedWordCount:
        typeof parsed.lastObservedWordCount === 'number' && parsed.lastObservedWordCount >= 0
          ? parsed.lastObservedWordCount
          : 0,
      ...(typeof parsed.lastDraftId === 'string' ? { lastDraftId: parsed.lastDraftId } : {}),
    };
    return evaluateTalkItOutGate(normalized, nowMs).state;
  } catch {
    return createUnlockedGateState(nowMs);
  }
}

export function saveTalkItOutGateState(state: TalkItOutGateState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(TALK_IT_OUT_GATE_LS_KEY, JSON.stringify(state));
  } catch {
    // Non-fatal storage quota fallback
  }
}

/**
 * Locks Talk It Out immediately after a voice/text interview sprint completes so
 * speaking reliably channels energy back into writing (+75 newly typed words).
 */
export function lockGateAfterSprint(
  currentDraftWordCount: number,
  draftId?: string,
  nowMs: number = Date.now(),
  requiredWords: number = DEFAULT_WRITE_TO_UNLOCK_WORDS
): TalkItOutGateState {
  const next: TalkItOutGateState = {
    locked: true,
    lockedAt: nowMs,
    lockedDateKey: getLocalDateKey(nowMs),
    requiredWords: Math.max(10, Math.round(requiredWords)),
    earnedWords: 0,
    lastObservedWordCount: Math.max(0, Math.round(currentDraftWordCount)),
    ...(draftId ? { lastDraftId: draftId } : {}),
  };
  saveTalkItOutGateState(next);
  return next;
}

/**
 * Updates Write-to-Unlock progress as the user types in Solis.
 * When `isAutoInsert` is true (e.g., 1-click "Insert Off-Ramp / Golden Line"),
 * we shift the baseline word count WITHOUT awarding credit so auto-inserted words
 * never bypass the +75 freshly typed words goal.
 */
export function recordDraftWordChange(
  prevState: TalkItOutGateState,
  nextWordCount: number,
  options: { draftId?: string; isAutoInsert?: boolean; nowMs?: number } = {}
): TalkItOutGateState {
  const nowMs = options.nowMs ?? Date.now();
  const evaluated = evaluateTalkItOutGate(prevState, nowMs).state;
  const safeCount = Math.max(0, Math.round(nextWordCount));

  if (!evaluated.locked) {
    return {
      ...evaluated,
      lastObservedWordCount: safeCount,
      ...(options.draftId ? { lastDraftId: options.draftId } : {}),
    };
  }

  // Switching to a different draft resets the baseline cleanly without false positive spikes
  if (options.draftId && evaluated.lastDraftId && options.draftId !== evaluated.lastDraftId) {
    const switched: TalkItOutGateState = {
      ...evaluated,
      lastDraftId: options.draftId,
      lastObservedWordCount: safeCount,
    };
    saveTalkItOutGateState(switched);
    return switched;
  }

  if (options.isAutoInsert) {
    const shifted: TalkItOutGateState = {
      ...evaluated,
      lastObservedWordCount: safeCount,
      ...(options.draftId ? { lastDraftId: options.draftId } : {}),
    };
    saveTalkItOutGateState(shifted);
    return shifted;
  }

  const delta = safeCount - evaluated.lastObservedWordCount;
  // Cap single-event paste spikes (>25 words in one keystroke) so pasting a paragraph doesn't cheat typing
  const creditedDelta = delta > 0 && delta <= 25 ? delta : 0;
  const earnedWords = evaluated.earnedWords + creditedDelta;
  const unlocked = earnedWords >= evaluated.requiredWords;

  const updated: TalkItOutGateState = {
    ...evaluated,
    locked: !unlocked,
    earnedWords: unlocked ? evaluated.requiredWords : earnedWords,
    lastObservedWordCount: safeCount,
    ...(options.draftId ? { lastDraftId: options.draftId } : {}),
  };
  saveTalkItOutGateState(updated);
  return updated;
}

export interface TalkItOutGateEvaluation {
  state: TalkItOutGateState;
  isLocked: boolean;
  wordsRemaining: number;
  progressPct: number;
  cooldownRemainingMs: number;
  resetReason?: 'words' | 'cooldown' | 'new-morning';
}

export function evaluateTalkItOutGate(
  state: TalkItOutGateState,
  nowMs: number = Date.now()
): TalkItOutGateEvaluation {
  if (!state.locked) {
    return {
      state,
      isLocked: false,
      wordsRemaining: 0,
      progressPct: 100,
      cooldownRemainingMs: 0,
    };
  }

  const todayKey = getLocalDateKey(nowMs);
  if (state.lockedDateKey && state.lockedDateKey !== todayKey) {
    const unlocked = createUnlockedGateState(nowMs);
    return {
      state: unlocked,
      isLocked: false,
      wordsRemaining: 0,
      progressPct: 100,
      cooldownRemainingMs: 0,
      resetReason: 'new-morning',
    };
  }

  const elapsedMs = Math.max(0, nowMs - state.lockedAt);
  if (state.lockedAt > 0 && elapsedMs >= GATE_COOLDOWN_MS) {
    const unlocked = createUnlockedGateState(nowMs);
    return {
      state: unlocked,
      isLocked: false,
      wordsRemaining: 0,
      progressPct: 100,
      cooldownRemainingMs: 0,
      resetReason: 'cooldown',
    };
  }

  if (state.earnedWords >= state.requiredWords) {
    const unlocked: TalkItOutGateState = { ...state, locked: false };
    return {
      state: unlocked,
      isLocked: false,
      wordsRemaining: 0,
      progressPct: 100,
      cooldownRemainingMs: 0,
      resetReason: 'words',
    };
  }

  const wordsRemaining = Math.max(0, state.requiredWords - state.earnedWords);
  const progressPct = Math.min(99, Math.round((state.earnedWords / Math.max(1, state.requiredWords)) * 100));
  const cooldownRemainingMs = Math.max(0, GATE_COOLDOWN_MS - elapsedMs);

  return {
    state,
    isLocked: true,
    wordsRemaining,
    progressPct,
    cooldownRemainingMs,
  };
}
