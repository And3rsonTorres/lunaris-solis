export type WritingPillar = 'clarity' | 'cadence' | 'voice' | 'volume';

export interface SentenceDetail {
  index: number;
  text: string;
  wordCount: number;
  lengthCategory: 'short' | 'medium' | 'long' | 'marathon';
  flags: Array<'marathon' | 'passive' | 'monotonous' | 'crutch'>;
}

export interface CoachingCard {
  pillar: 'clarity' | 'cadence' | 'voice';
  severity: 'high' | 'medium' | 'low';
  title: string;
  excerpt: string;
  explanation: string;
  actionableTip: string;
  suggestedRewrite?: string | null;
}

export interface WritingMetrics {
  wordCount: number;
  sentenceCount: number;
  paragraphCount: number;
  readingTimeSec: number;
  avgSentenceLength: number;
  burstiness: number;
  fkGrade: number;
  passiveCount: number;
  passiveRate: number;
  hedgeCount: number;
  hedgeRatePer100: number;
  adverbCount: number;
  lexicalRichness: number;
  transitionCount: number;
}

export interface WritingAnalysis {
  overallScore: number;
  gradeLabel: 'Masterwork' | 'Editorial Grade' | 'Polished Draft' | 'Developing Voice';
  pillars: {
    clarity: number;
    cadence: number;
    voice: number;
  };
  weakestPillar: 'clarity' | 'cadence' | 'voice';
  strongestPillar: 'clarity' | 'cadence' | 'voice';
  metrics: WritingMetrics;
  sentenceDetails: SentenceDetail[];
  hedgeHits: Array<{ word: string; count: number }>;
  repeatedWords: Array<{ word: string; count: number }>;
  personalCrutchHits: Array<{ word: string; count: number; historicalCount: number }>;
  coachingCards: CoachingCard[];
}

export interface CrutchWordStat {
  word: string;
  totalUses: number;
  docCount: number;
  isHedge: boolean;
}

export interface StyleFingerprint {
  entryCount: number;
  starredCount: number;
  totalWords: number;
  avgOverallScore: number;
  pillarAverages: {
    clarity: number;
    cadence: number;
    voice: number;
  };
  signatureMetrics: {
    avgSentenceLength: number;
    burstiness: number;
    lexicalRichness: number;
    passiveRate: number;
    hedgeRate: number;
  };
  voiceDescriptors: string[];
  crutchWords: CrutchWordStat[];
  strengths: Array<'clarity' | 'cadence' | 'voice'>;
  growthAreas: Array<'clarity' | 'cadence' | 'voice'>;
}

export type QuestCategory = 'vault-synthesis' | 'craft-drill' | 'creative-reflection';

export interface WritingQuest {
  id: string;
  title: string;
  category: QuestCategory;
  targetPillar: WritingPillar;
  prompt: string;
  xpReward: number;
  minWords: number;
  sourceBookTitle?: string;
  sourceNoteTitle?: string;
  sourceHighlight?: string;
  wikilinks: string[];
  completed: boolean;
  constraintLabel: string;
}

export interface WritingEntry {
  id: string;
  noteId: string; // Link to VaultNote id
  title: string;
  content: string;
  createdAt: number;
  updatedAt: number;
  dateKey: string; // YYYY-MM-DD
  durationSec: number;
  starred: boolean;
  isWeeklyAssessment: boolean;
  questId?: string;
  questTitle?: string;
  xpEarned: number;
  analysis: WritingAnalysis;
  linkedEntities: string[]; // [[wikilinks]] extracted
}

export interface PillarMastery {
  xp: number;
  level: number;
  nextLevelXp: number;
  progressPct: number;
}

export interface WritingBadge {
  id: string;
  title: string;
  description: string;
  icon: string;
  unlockedAt?: number;
}

export interface WritingProfile {
  totalXp: number;
  level: number;
  rankTitle: string;
  nextLevelXp: number;
  currentLevelFloorXp: number;
  pillars: Record<WritingPillar, PillarMastery>;
  completedQuestIds: string[];
  dailyQuestsDateKey: string;
  unlockedBadgeIds: string[];
  weeklyAssessmentsCompleted: number;
  lastWeeklyAssessmentDate?: string;
  totalWordsWritten: number;
  totalWritingMinutes: number;
}

export interface WeeklyConstraint {
  label: string;
  check: (analysis: WritingAnalysis | null, rawText: string) => boolean;
}

export interface WeeklyChallenge {
  title: string;
  focusPillar: 'clarity' | 'cadence' | 'voice';
  prompt: string;
  xpReward: number;
  constraints: WeeklyConstraint[];
}

export interface CraftPrescription {
  id: string;
  pillar: 'clarity' | 'cadence' | 'voice';
  title: string;
  author: string;
  source: string;
  advice: string;
  passage: string;
}

export type OracleMood = 'analytical' | 'reflective' | 'creative' | 'persuasive';
export type OracleFormat = 'micro-essay' | 'vault-synthesis' | 'story-scene' | 'letter';

// Shared Solis Audio Reflections & Lunaris Book Briefings (v0.5.0)
export type PodcastAppOrigin = 'solis' | 'lunaris';

export type PodcastFormat =
  | 'deep-dive'
  | 'solo-essay'
  | 'socratic'
  | 'previously-on'
  | 'book-club';

export type PodcastLength = 'short' | 'standard' | 'deep';

export type PodcastSpeakerRole = 'hostA' | 'hostB';

export interface PodcastTurn {
  id: string;
  speaker: PodcastSpeakerRole;
  speakerName: string;
  text: string;
  /** Optional turn-level vocal delivery cue for Gemini 3.8 TTS speech_metadata.style */
  deliveryStyle?: string;
  /** Exact start offset in seconds when rendered to WAV */
  startTime?: number;
  /** Exact end offset in seconds when rendered to WAV */
  endTime?: number;
}

export interface PodcastExternalSource {
  title: string;
  url: string;
  kind: 'url' | 'web-search';
}

export interface PodcastShowNotes {
  coreThesis: string;
  keyInsights: string[];
  blindSpots: string[];
  /** 2–3 selectable follow-up angles so the user picks the one they want */
  followUpPrompts: string[];
  /** Shown on Lunaris "Previously On..." episodes (e.g. "Spoiler-Free · Capped at Page 112 (48%)") */
  spoilerCapLabel?: string;
  /** Exact source provenance (e.g. "Grounded in 10.4k chars from Ch. 1–4 + 5 highlights") */
  groundingLabel?: string;
  /** External web articles or live web-search citations woven into the episode */
  externalSources?: PodcastExternalSource[];
}

export interface PodcastEpisode {
  id: string;
  appOrigin: PodcastAppOrigin;
  title: string;
  format: PodcastFormat;
  length: PodcastLength;
  sourceIds: string[];
  sourceTitles: string[];
  linkedHighlightIds: string[];
  hostAVoice: string;
  hostBVoice: string;
  hostAName: string;
  hostBName: string;
  turns: PodcastTurn[];
  showNotes: PodcastShowNotes;
  durationSec?: number;
  /** Transient local flag indicating an IndexedDB WAV blob exists on this device */
  hasLocalAudio?: boolean;
  /** True when the rendered WAV audio has been uploaded to E2EE Turso chunk storage */
  cloudAudioSynced?: boolean;
  cloudAudioSyncedAt?: number;
  engineUsed: 'ai-gemini' | 'ai-local' | 'heuristic';
  createdAt: number;
  updatedAt: number;
}

// Solis "Talk It Out" — 1-on-1 Live Curious Interviewer + Write-to-Unlock Gate
export interface TalkItOutTurn {
  id: string;
  role: 'user' | 'interviewer';
  text: string;
  timestamp: number;
}

export interface TalkItOutGoldenLine {
  id: string;
  quote: string;
  whyItMatters: string;
  createdAt: number;
  inserted?: boolean;
}

export interface TalkItOutOffRamp {
  openingParagraph: string;
  followUpPrompts: string[];
  coreThread: string;
}

export interface TalkItOutSession {
  id: string;
  appOrigin: PodcastAppOrigin;
  draftId?: string;
  draftTitle: string;
  hostName: string;
  hostVoice: string;
  mode: 'live-webrtc' | 'live-websocket' | 'text-fallback';
  modelUsed?: string;
  durationSec: number;
  turns: TalkItOutTurn[];
  goldenLines: TalkItOutGoldenLine[];
  offRamp?: TalkItOutOffRamp;
  /** True once synced to E2EE Turso cloud */
  cloudSynced?: boolean;
  cloudSyncedAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface TalkItOutGateState {
  locked: boolean;
  lockedAt: number;
  /** Local YYYY-MM-DD when the lock began (auto-resets next morning) */
  lockedDateKey: string;
  /** Target newly typed words required to unlock */
  requiredWords: number;
  /** Newly typed words earned since the sprint ended (excludes auto-inserted text) */
  earnedWords: number;
  /** Last observed draft word count used to compute real human typing deltas */
  lastObservedWordCount: number;
  /** Optional ID of the draft being tracked */
  lastDraftId?: string;
}

