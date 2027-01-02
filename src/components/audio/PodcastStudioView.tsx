'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Headphones,
  Sparkles,
  Play,
  Pause,
  RotateCcw,
  RotateCw,
  Download,
  FileText,
  Trash2,
  Plus,
  ShieldCheck,
  Volume2,
  Loader2,
  Edit3,
  Check,
  Feather,
  X,
  Users,
  Rss,
  AlertTriangle,
  CloudDownload,
  Upload,
  Globe,
  Link2,
  ExternalLink,
  Search,
  Tag,
  CloudUpload,
  HardDrive,
  Mic,
} from 'lucide-react';
import { Book, BookHighlight } from '@/types/book';
import {
  PodcastAppOrigin,
  PodcastEpisode,
  PodcastFormat,
  PodcastLength,
  PodcastTurn,
  TalkItOutGateState,
  WritingEntry,
} from '@/types/writing';
import {
  FORMAT_META,
  buildPodcastMarkdownExport,
  countEpisodeWords,
  ensureDistinctHostVoices,
  filterSpoilerFreeHighlights,
  generatePodcastEpisode,
} from '@/lib/audio/podcastScriptService';
import {
  BookAvailabilityInfo,
  BookContextScope,
  BookKeywordCandidate,
  ExternalArticleContext,
  ExtractedBookContext,
  checkBooksLocalAvailability,
  downloadAndSaveWebResearch,
  extractBookContextForPodcast,
  extractBookKeywords,
  extractDraftKeywords,
  fetchExternalArticleForPodcast,
  hydrateBookFromLocalFile,
  hydrateBookFromTurso,
  loadCachedResearchAside,
} from '@/lib/audio/bookContextExtractor';
import {
  PODCAST_VOICES,
  SynthesizeWavProgress,
  WebSpeechEpisodeController,
  createWebSpeechEpisodePlayer,
  getRecommendedVoicesForHosts,
  previewPodcastVoice,
  stripInlineVocalTags,
  synthesizePodcastWav,
} from '@/lib/audio/podcastAudio';
import { getPodcastAudioBlob, savePodcastAudioBlob } from '@/lib/storage/idb';
import {
  TursoUploadProgress,
  pullPodcastAudioFromTurso,
  uploadPodcastEpisodeToTurso,
} from '@/lib/audio/podcastTursoSync';
import { countDraftWords, loadTalkItOutGateState } from '@/lib/writing/talkItOutGate';
import { SolisReflectionPayload } from '@/lib/appLinks';
import { TalkItOutPanel } from '@/components/writing/TalkItOutPanel';
import { RssFeedsPanel } from './RssFeedsPanel';

export interface PodcastSeedRequest {
  nonce: number;
  format?: PodcastFormat;
  draft?: { id: string; title: string; content: string };
  bookIds?: string[];
  highlightIds?: string[];
}

interface PodcastStudioViewProps {
  appOrigin: PodcastAppOrigin;
  episodes: PodcastEpisode[];
  onSaveEpisode: (ep: PodcastEpisode) => Promise<void>;
  onDeleteEpisode: (episodeId: string) => Promise<void>;
  /** Solis inputs */
  writingEntries?: WritingEntry[];
  /** Lunaris / shared inputs */
  books?: Book[];
  highlights?: BookHighlight[];
  /** Optional BYOK Gemini API key */
  geminiApiKey?: string;
  /** Optional pre-seeded request from toolbar / BookDetails / HighlightsHub */
  seedRequest?: PodcastSeedRequest | null;
  /** Solis: start a follow-up draft from a selected prompt */
  onStartFollowUpDraft?: (title: string, promptText: string) => void;
  /** Solis: shared Write-to-Unlock gate & direct insert callback for Talk It Out tab */
  talkItOutGate?: TalkItOutGateState;
  onTalkItOutGateChange?: (next: TalkItOutGateState) => void;
  /** Lunaris: open a reflection in Solis from a briefing */
  onReflectInSolis?: (payload: SolisReflectionPayload) => void;
  /** Optional: save an RSS episode / briefing as an Obsidian Vault note */
  onSaveToVault?: (title: string, markdown: string) => Promise<void> | void;
  /** Lunaris: notify parent when an episode is playing so persistent mini-player can stay synced */
  onActivePlaybackChange?: (payload: {
    episode: PodcastEpisode;
    isPlaying: boolean;
    currentTime: number;
    duration: number;
    activeTurnText: string;
    togglePlay: () => void;
    skip: (deltaSec: number) => void;
    stop: () => void;
  } | null) => void;
}

const SPEED_OPTIONS = [0.8, 1.0, 1.25, 1.5, 2.0] as const;

function formatSec(sec?: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export const PodcastStudioView: React.FC<PodcastStudioViewProps> = ({
  appOrigin,
  episodes,
  onSaveEpisode,
  onDeleteEpisode,
  writingEntries = [],
  books = [],
  highlights = [],
  geminiApiKey,
  seedRequest,
  onStartFollowUpDraft,
  talkItOutGate,
  onTalkItOutGateChange,
  onReflectInSolis,
  onSaveToVault,
  onActivePlaybackChange,
}) => {
  const isSolis = appOrigin === 'solis';
  const [studioTab, setStudioTab] = useState<'studio' | 'talk' | 'feeds'>('studio');
  const [localGateState, setLocalGateState] = useState<TalkItOutGateState>(() => loadTalkItOutGateState());
  const effectiveGateState = talkItOutGate || localGateState;
  const handleEffectiveGateChange = (next: TalkItOutGateState) => {
    setLocalGateState(next);
    onTalkItOutGateChange?.(next);
  };
  const [tursoUploadProgress, setTursoUploadProgress] = useState<TursoUploadProgress | null>(null);
  const [pullingAudioId, setPullingAudioId] = useState<string | null>(null);
  const [pullAudioPercent, setPullAudioPercent] = useState<number>(0);
  const [rssUnreadCount, setRssUnreadCount] = useState<number>(0);
  const availableFormats: PodcastFormat[] = isSolis
    ? ['deep-dive', 'solo-essay', 'socratic']
    : ['previously-on', 'book-club'];

  // Composer state
  const initialFormat: PodcastFormat = isSolis ? 'deep-dive' : 'previously-on';
  const initialVoices = getRecommendedVoicesForHosts(
    FORMAT_META[initialFormat].defaultHostA,
    FORMAT_META[initialFormat].defaultHostB,
    FORMAT_META[initialFormat].twoHost
  );
  const [format, setFormat] = useState<PodcastFormat>(initialFormat);
  const [length, setLength] = useState<PodcastLength>('standard');
  const [bookScope, setBookScope] = useState<BookContextScope>('up-to-progress');
  const [hostAVoice, setHostAVoice] = useState<string>(initialVoices.voiceA);
  const [hostBVoice, setHostBVoice] = useState<string>(initialVoices.voiceB);
  const [previewingVoiceId, setPreviewingVoiceId] = useState<string | null>(null);
  const [autoRenderAudio, setAutoRenderAudio] = useState<boolean>(false);

  // Compact user-selectable sources (never auto-dump everything!)
  const [activeSeedDraft, setActiveSeedDraft] = useState<{ id: string; title: string; content: string } | null>(null);
  const [includeSeedDraft, setIncludeSeedDraft] = useState(true);
  const [selectedEntryIds, setSelectedEntryIds] = useState<string[]>([]);
  const [selectedBookIds, setSelectedBookIds] = useState<string[]>(() =>
    !isSolis && books[0] ? [books[0].id] : []
  );
  const [selectedHighlightIds, setSelectedHighlightIds] = useState<string[]>([]);
  const [showHighlightPicker, setShowHighlightPicker] = useState(false);

  // Local DB availability check (detect metadata-only books) & one-click DB hydration
  const [bookAvailability, setBookAvailability] = useState<Record<string, BookAvailabilityInfo>>({});
  const [hydratingBookId, setHydratingBookId] = useState<string | null>(null);
  const [hydratePercent, setHydratePercent] = useState<number | null>(null);
  const attachFileInputRef = useRef<HTMLInputElement | null>(null);
  const attachTargetBookIdRef = useRef<string | null>(null);

  // Selectable Book-Name & Book-Content Keywords + Auto-Research
  const [selectedKeywords, setSelectedKeywords] = useState<string[]>([]);
  const [customKeywordInput, setCustomKeywordInput] = useState('');
  const [isAutoResearching, setIsAutoResearching] = useState(false);
  const [autoResearchOnGenerate, setAutoResearchOnGenerate] = useState(true);

  // External podcast sources (SSRF-hardened article URLs + opt-in Gemini Live Web Search)
  const [externalArticles, setExternalArticles] = useState<ExternalArticleContext[]>([]);
  const [externalUrlInput, setExternalUrlInput] = useState('');
  const [isFetchingUrl, setIsFetchingUrl] = useState(false);
  const [enableWebSearch, setEnableWebSearch] = useState(false);

  // Generation / Rendering status
  const [isGeneratingScript, setIsGeneratingScript] = useState(false);
  const [renderProgress, setRenderProgress] = useState<SynthesizeWavProgress | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const renderAbortRef = useRef<AbortController | null>(null);

  // Library filter ("All · Lunaris · Solis", defaults to current app)
  const [originFilter, setOriginFilter] = useState<'all' | 'solis' | 'lunaris'>(appOrigin);
  const [selectedEpisodeId, setSelectedEpisodeId] = useState<string | null>(
    () => episodes.find((e) => e.appOrigin === appOrigin)?.id || episodes[0]?.id || null
  );
  const [editingTurnId, setEditingTurnId] = useState<string | null>(null);
  const [selectedPromptIdx, setSelectedPromptIdx] = useState<number>(0);

  // Playback state (HTML5 Audio for WAV OR Web Speech API fallback)
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const webSpeechRef = useRef<WebSpeechEpisodeController | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioRefreshSeq, setAudioRefreshSeq] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackMode, setPlaybackMode] = useState<'wav' | 'speech'>('wav');
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speed, setSpeed] = useState<number>(1.0);
  const [activeTurnIdx, setActiveTurnIdx] = useState<number>(0);

  // Apply incoming seedRequest during render (React 19 recommended pattern — avoids cascading effect renders)
  const [prevSeedNonce, setPrevSeedNonce] = useState<number>(0);
  if (seedRequest && seedRequest.nonce !== prevSeedNonce) {
    setPrevSeedNonce(seedRequest.nonce);
    if (seedRequest.format) setFormat(seedRequest.format);
    if (seedRequest.draft) {
      setActiveSeedDraft(seedRequest.draft);
      setIncludeSeedDraft(true);
    }
    if (seedRequest.bookIds && seedRequest.bookIds.length > 0) {
      setSelectedBookIds(seedRequest.bookIds.slice(0, 3));
    }
    if (seedRequest.highlightIds && seedRequest.highlightIds.length > 0) {
      setSelectedHighlightIds(seedRequest.highlightIds.slice(0, 5));
      setShowHighlightPicker(true);
    }
    setStatusMessage('Sources loaded — review your selected items below and tap Generate Script & Insights.');
  }

  const filteredEpisodes = useMemo(() => {
    if (originFilter === 'all') return episodes;
    return episodes.filter((ep) => ep.appOrigin === originFilter);
  }, [episodes, originFilter]);

  const activeEpisode = useMemo(() => {
    return (
      episodes.find((ep) => ep.id === selectedEpisodeId) ||
      filteredEpisodes[0] ||
      null
    );
  }, [episodes, filteredEpisodes, selectedEpisodeId]);

  // Candidate highlights scoped to selected books (for Lunaris) or recent highlights (for Solis)
  const suggestedHighlights = useMemo(() => {
    if (!isSolis && selectedBookIds.length > 0) {
      if (format === 'previously-on') {
        const targetBook = books.find((b) => b.id === selectedBookIds[0]);
        if (targetBook) {
          return filterSpoilerFreeHighlights(targetBook, highlights).allowed.slice(0, 8);
        }
      }
      return highlights
        .filter((h) => selectedBookIds.includes(h.bookId))
        .slice(0, 8);
    }
    return highlights.slice(0, 8);
  }, [isSolis, format, selectedBookIds, books, highlights]);

  // Reset playback state when activeEpisode switches (React 19 render-time adjustment)
  const activeEpisodeId = activeEpisode?.id ?? null;
  const activeEpisodeHasAudio = Boolean(activeEpisode?.hasLocalAudio);
  const activeEpisodeDuration = activeEpisode?.durationSec || 0;
  const [prevEpisodeKey, setPrevEpisodeKey] = useState<string | null>(activeEpisodeId);
  if (activeEpisodeId !== prevEpisodeKey) {
    setPrevEpisodeKey(activeEpisodeId);
    setIsPlaying(false);
    setCurrentTime(0);
    setActiveTurnIdx(0);
    setSelectedPromptIdx(0);
    setDuration(activeEpisodeDuration);
    if (!activeEpisodeId) {
      setAudioUrl(null);
      setPlaybackMode('speech');
    }
  }

  // Load local WAV blob asynchronously whenever activeEpisode changes or a render/pull refreshes audio
  useEffect(() => {
    let revokedUrl: string | null = null;
    let cancelled = false;
    webSpeechRef.current?.stop();

    if (!activeEpisodeId) return;

    void getPodcastAudioBlob(activeEpisodeId)
      .then((blob) => {
        if (cancelled) return;
        if (blob) {
          const url = URL.createObjectURL(blob);
          revokedUrl = url;
          setAudioUrl(url);
          setPlaybackMode('wav');
        } else {
          setAudioUrl(null);
          setPlaybackMode('speech');
        }
      })
      .catch(() => {
        if (cancelled) return;
        setAudioUrl(null);
        setPlaybackMode('speech');
      });

    return () => {
      cancelled = true;
      if (revokedUrl) URL.revokeObjectURL(revokedUrl);
    };
  }, [activeEpisodeId, activeEpisodeHasAudio, audioRefreshSeq]);

  // Derive active turn index for WAV playback without setState in an effect
  const displayTurnIdx = useMemo(() => {
    if (playbackMode !== 'wav' || !activeEpisode) return activeTurnIdx;
    const idx = activeEpisode.turns.findIndex(
      (t) =>
        typeof t.startTime === 'number' &&
        typeof t.endTime === 'number' &&
        currentTime >= t.startTime &&
        currentTime <= t.endTime + 0.35
    );
    return idx >= 0 ? idx : activeTurnIdx;
  }, [currentTime, playbackMode, activeEpisode, activeTurnIdx]);

  const togglePlay = useCallback(() => {
    if (!activeEpisode) return;
    if (playbackMode === 'wav' && audioUrl && audioRef.current) {
      if (isPlaying) {
        audioRef.current.pause();
        setIsPlaying(false);
      } else {
        audioRef.current.playbackRate = speed;
        void audioRef.current.play().catch(() => {});
        setIsPlaying(true);
      }
      return;
    }

    // Web Speech API fallback
    if (isPlaying) {
      webSpeechRef.current?.pause();
      setIsPlaying(false);
    } else {
      webSpeechRef.current?.stop();
      const ctrl = createWebSpeechEpisodePlayer(activeEpisode.turns, {
        onTurnChange: (idx) => setActiveTurnIdx(idx),
        onPlayingChange: (p) => setIsPlaying(p),
        onEnded: () => setIsPlaying(false),
      });
      ctrl.setRate(speed);
      webSpeechRef.current = ctrl;
      ctrl.playFrom(activeTurnIdx);
    }
  }, [activeEpisode, playbackMode, audioUrl, isPlaying, speed, activeTurnIdx]);

  const handleSkip = useCallback(
    (deltaSec: number) => {
      if (playbackMode === 'wav' && audioRef.current) {
        const next = Math.max(0, Math.min(duration || 0, audioRef.current.currentTime + deltaSec));
        audioRef.current.currentTime = next;
        setCurrentTime(next);
      } else if (activeEpisode) {
        const nextIdx = Math.max(
          0,
          Math.min(activeEpisode.turns.length - 1, activeTurnIdx + (deltaSec > 0 ? 1 : -1))
        );
        setActiveTurnIdx(nextIdx);
        if (isPlaying) webSpeechRef.current?.playFrom(nextIdx);
      }
    },
    [playbackMode, duration, activeEpisode, activeTurnIdx, isPlaying]
  );

  const handleStopAll = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    webSpeechRef.current?.stop();
    setIsPlaying(false);
    onActivePlaybackChange?.(null);
  }, [onActivePlaybackChange]);

  // MediaSession lockscreen controls
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !activeEpisode) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: activeEpisode.title,
        artist: `${activeEpisode.hostAName}${FORMAT_META[activeEpisode.format].twoHost ? ` & ${activeEpisode.hostBName}` : ''}`,
        album: activeEpisode.appOrigin === 'solis' ? 'Solis Audio Reflections' : 'Lunaris Audio Briefings',
      });
      navigator.mediaSession.setActionHandler('play', () => togglePlay());
      navigator.mediaSession.setActionHandler('pause', () => togglePlay());
      navigator.mediaSession.setActionHandler('seekbackward', () => handleSkip(-15));
      navigator.mediaSession.setActionHandler('seekforward', () => handleSkip(15));
    } catch {
      // MediaSession not supported in this context
    }
  }, [activeEpisode, togglePlay, handleSkip]);

  // Report playback state to parent mini-player (Lunaris)
  useEffect(() => {
    if (!onActivePlaybackChange) return;
    if (!activeEpisode || (!isPlaying && currentTime === 0)) return;
    const turnText = activeEpisode.turns[activeTurnIdx]?.text || '';
    onActivePlaybackChange({
      episode: activeEpisode,
      isPlaying,
      currentTime,
      duration,
      activeTurnText: turnText,
      togglePlay,
      skip: handleSkip,
      stop: handleStopAll,
    });
  }, [
    onActivePlaybackChange,
    activeEpisode,
    isPlaying,
    currentTime,
    duration,
    activeTurnIdx,
    togglePlay,
    handleSkip,
    handleStopAll,
  ]);

  const handleRenderAudio = useCallback(
    async (episode: PodcastEpisode) => {
      if (!geminiApiKey?.trim()) {
        setErrorMessage('Add your personal Gemini API key in Settings to render downloadable .wav audio (or tap Play with Device Voice below).');
        return;
      }
      setErrorMessage(null);
      const controller = new AbortController();
      renderAbortRef.current = controller;
      setRenderProgress({ completedTurns: 0, totalTurns: episode.turns.length, statusMessage: 'Starting audio synthesis…' });

      try {
        const { blob, durationSec, timedTurns } = await synthesizePodcastWav(episode, geminiApiKey, {
          onProgress: (p) => setRenderProgress(p),
          signal: controller.signal,
        });
        await savePodcastAudioBlob(episode.id, blob);
        const updated: PodcastEpisode = {
          ...episode,
          turns: timedTurns,
          durationSec,
          hasLocalAudio: true,
          updatedAt: Date.now(),
        };
        await onSaveEpisode(updated);
        setDuration(durationSec);
        setPlaybackMode('wav');
        setAudioRefreshSeq((n) => n + 1);
        setStatusMessage(`Rendered ${formatSec(durationSec)} podcast audio (.wav) and cached locally in IndexedDB.`);
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') {
          setStatusMessage('Audio rendering cancelled.');
        } else {
          setErrorMessage((err as Error)?.message || 'Failed to render podcast audio.');
        }
      } finally {
        renderAbortRef.current = null;
        setRenderProgress(null);
      }
    },
    [geminiApiKey, onSaveEpisode]
  );

  const handleGenerateScript = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setIsGeneratingScript(true);

    try {
      const chosenDrafts: Array<{ id: string; title: string; content: string }> = [];
      if (activeSeedDraft && includeSeedDraft) {
        chosenDrafts.push(activeSeedDraft);
      }
      if (isSolis) {
        for (const id of selectedEntryIds) {
          const entry = writingEntries.find((e) => e.id === id);
          if (entry && !chosenDrafts.some((d) => d.id === entry.id)) {
            chosenDrafts.push({ id: entry.id, title: entry.title, content: entry.content });
          }
        }
        // Fallback: if nothing explicitly checked, use the most recent entry
        if (chosenDrafts.length === 0 && writingEntries[0]) {
          chosenDrafts.push({
            id: writingEntries[0].id,
            title: writingEntries[0].title,
            content: writingEntries[0].content,
          });
        }
      }

      const chosenBooks = !isSolis
        ? books.filter((b) => selectedBookIds.includes(b.id)).slice(0, format === 'previously-on' ? 1 : 3)
        : [];
      if (!isSolis && chosenBooks.length === 0 && chosenDrafts.length === 0 && books[0]) {
        chosenBooks.push(books[0]);
      }

      const chosenHighlights = highlights.filter((h) => selectedHighlightIds.includes(h.id));

      // Extract real, deterministic book chapters/pages from IndexedDB (never random snippets)
      const effectiveScope: BookContextScope =
        format === 'previously-on' && bookScope === 'full-book' ? 'up-to-progress' : bookScope;
      const bookContexts: ExtractedBookContext[] = [];
      if (chosenBooks.length > 0) {
        setStatusMessage(`Reading exact book sections (${effectiveScope.replace(/-/g, ' ')})…`);
        const perBookBudget = Math.max(4500, Math.floor(14_000 / chosenBooks.length));
        for (const b of chosenBooks) {
          const ctx = await extractBookContextForPodcast(b, effectiveScope, perBookBudget);
          bookContexts.push(ctx);
        }
      }

      // Stage 1 (Decoupled): Load or download web research dossier & put it aside BEFORE script writing
      // so Act 1 / Act 2 never time out (504) waiting on Google Search during script synthesis!
      let mergedExternalArticles = [...externalArticles];
      const wantsResearchStage =
        format !== 'previously-on' &&
        (enableWebSearch || autoResearchOnGenerate) &&
        mergedExternalArticles.length === 0 &&
        (chosenBooks.length > 0 || chosenDrafts.length > 0);

      if (wantsResearchStage) {
        const researchTitle = chosenBooks[0]?.title || chosenDrafts[0]?.title || '';
        const researchAuthor = chosenBooks[0]?.author;
        const cached = researchTitle ? loadCachedResearchAside(researchTitle, selectedKeywords) : [];
        if (cached.length > 0) {
          mergedExternalArticles = cached;
          setExternalArticles(cached);
          setStatusMessage(`Loaded saved research dossier (${cached.length} source${cached.length === 1 ? '' : 's'}) from cache…`);
        } else if (researchTitle) {
          try {
            setStatusMessage(
              enableWebSearch && geminiApiKey?.trim()
                ? `Stage 1: Running standalone web search for "${researchTitle}" & saving dossier aside…`
                : `Stage 1: Fetching background research for "${researchTitle}" & saving aside…`
            );
            const researchRes = await downloadAndSaveWebResearch({
              bookTitle: researchTitle,
              author: researchAuthor,
              keywords: selectedKeywords,
              geminiApiKey,
              useGoogleSearch: Boolean(enableWebSearch && geminiApiKey?.trim()),
            });
            if (researchRes.articles.length > 0) {
              mergedExternalArticles = researchRes.articles;
              setExternalArticles(researchRes.articles);
            }
          } catch {
            // Non-fatal: proceed directly with local book prose
          }
        }
      }

      const distinctVoices = ensureDistinctHostVoices(
        FORMAT_META[format].twoHost,
        hostAVoice,
        hostBVoice
      );

      setStatusMessage(
        geminiApiKey?.trim()
          ? 'Stage 2: Synthesizing multi-act podcast dialogue from your book & saved research…'
          : 'Synthesizing local offline script (add your BYOK Gemini key in Settings for full multi-act AI discussions & studio voices)…'
      );

      const ep = await generatePodcastEpisode({
        appOrigin,
        format,
        length,
        drafts: chosenDrafts,
        books: chosenBooks,
        bookContexts,
        externalArticles: mergedExternalArticles,
        focusKeywords: selectedKeywords,
        // Web search already ran & was saved aside in Stage 1 — never block script acts on search!
        enableWebSearch: false,
        highlights: chosenHighlights,
        hostAVoice: distinctVoices.hostAVoice,
        hostBVoice: distinctVoices.hostBVoice,
        apiKey: geminiApiKey,
        onProgress: (msg) => setStatusMessage(msg),
      });

      await onSaveEpisode(ep);
      setSelectedEpisodeId(ep.id);
      setOriginFilter(appOrigin);
      const wordCount = countEpisodeWords(ep.turns);
      const estMin = Math.max(1, Math.round(wordCount / 145));
      const uniqueSpeakers = new Set(ep.turns.map((t) => t.speaker)).size;
      setStatusMessage(
        `Generated "${ep.title}" — ${ep.turns.length} turns · ${wordCount} words (~${estMin} min) · ${uniqueSpeakers} host${uniqueSpeakers === 1 ? '' : 's'}${ep.showNotes.groundingLabel ? ` · ${ep.showNotes.groundingLabel}` : ''} (${ep.engineUsed === 'ai-gemini' ? 'BYOK Gemini' : ep.engineUsed === 'ai-local' ? 'On-Device AI' : 'Offline Fallback'}). Click "Render Real Studio Voices (.wav)" below to hear ${ep.hostAName} (${ep.hostAVoice})${FORMAT_META[ep.format].twoHost ? ` & ${ep.hostBName} (${ep.hostBVoice})` : ''}.`
      );

      if (autoRenderAudio && geminiApiKey?.trim()) {
        await handleRenderAudio(ep);
      }
    } catch (err) {
      setStatusMessage(null);
      setErrorMessage((err as Error)?.message || 'Failed to generate podcast script.');
    } finally {
      setIsGeneratingScript(false);
    }
  };

  // Detect metadata-only books in local IndexedDB whenever the visible book list changes
  const refreshBookAvailability = useCallback(async () => {
    if (isSolis || books.length === 0) return;
    const map = await checkBooksLocalAvailability(books.slice(0, 12));
    setBookAvailability(map);
  }, [books, isSolis]);

  useEffect(() => {
    let cancelled = false;
    if (isSolis || books.length === 0) return;
    void checkBooksLocalAvailability(books.slice(0, 12)).then((map) => {
      if (!cancelled) setBookAvailability(map);
    });
    return () => {
      cancelled = true;
    };
  }, [books, isSolis]);

  // Extract selectable keywords from the primary selected book's NAME + local DB prose
  const primarySelectedBook = useMemo(() => {
    if (isSolis) return null;
    return books.find((b) => selectedBookIds.includes(b.id)) || books[0] || null;
  }, [books, selectedBookIds, isSolis]);

  const primaryBookHighlights = useMemo(() => {
    if (!primarySelectedBook) return [];
    return highlights.filter((h) => h.bookId === primarySelectedBook.id).map((h) => h.text);
  }, [primarySelectedBook, highlights]);

  const [dbProseForKeywords, setDbProseForKeywords] = useState<{ bookId: string; text: string } | null>(null);
  const [customKeywordList, setCustomKeywordList] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    if (!primarySelectedBook) return;
    void extractBookContextForPodcast(primarySelectedBook, 'up-to-progress', 8_000).then((ctx) => {
      if (!cancelled && ctx.grounded && ctx.text) {
        setDbProseForKeywords({ bookId: primarySelectedBook.id, text: ctx.text });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [primarySelectedBook]);

  const solisSelectedDrafts = useMemo(() => {
    if (!isSolis) return [];
    const list: Array<{ id: string; title: string; content: string }> = [];
    if (activeSeedDraft && includeSeedDraft) {
      list.push(activeSeedDraft);
    }
    for (const id of selectedEntryIds) {
      const entry = writingEntries.find((e) => e.id === id);
      if (entry && !list.some((d) => d.id === entry.id)) {
        list.push({ id: entry.id, title: entry.title || 'Untitled Reflection', content: entry.content || '' });
      }
    }
    if (list.length === 0 && writingEntries[0]) {
      list.push({
        id: writingEntries[0].id,
        title: writingEntries[0].title || 'Untitled Reflection',
        content: writingEntries[0].content || '',
      });
    }
    return list;
  }, [isSolis, activeSeedDraft, includeSeedDraft, selectedEntryIds, writingEntries]);

  const solisTotalWords = useMemo(() => {
    if (!isSolis) return 0;
    const draftWords = solisSelectedDrafts.reduce((acc, d) => acc + countDraftWords(d.content), 0);
    const hlWords = highlights
      .filter((h) => selectedHighlightIds.includes(h.id))
      .reduce((acc, h) => acc + countDraftWords(h.text), 0);
    return draftWords + hlWords;
  }, [isSolis, solisSelectedDrafts, highlights, selectedHighlightIds]);

  const keywordCandidates = useMemo<BookKeywordCandidate[]>(() => {
    const base = isSolis
      ? extractDraftKeywords(solisSelectedDrafts)
      : primarySelectedBook
        ? extractBookKeywords(
            primarySelectedBook,
            dbProseForKeywords?.bookId === primarySelectedBook.id ? dbProseForKeywords.text : undefined,
            primaryBookHighlights
          )
        : [];
    const seen = new Set(base.map((k) => k.term.toLowerCase()));
    const merged = [...base];
    for (const custom of customKeywordList) {
      if (!seen.has(custom.toLowerCase())) {
        seen.add(custom.toLowerCase());
        merged.push({ term: custom, source: 'custom' });
      }
    }
    return merged;
  }, [isSolis, solisSelectedDrafts, primarySelectedBook, dbProseForKeywords, primaryBookHighlights, customKeywordList]);

  // Reset default selected keywords & cached research cleanly during render when switching primary source (React 19 pattern)
  const [prevKeywordSourceId, setPrevKeywordSourceId] = useState<string | null>(null);
  const currentKeywordSourceId = isSolis
    ? solisSelectedDrafts.map((d) => `${d.id}:${d.content.length}`).join('|') || null
    : primarySelectedBook?.id || null;
  if (currentKeywordSourceId !== prevKeywordSourceId) {
    setPrevKeywordSourceId(currentKeywordSourceId);
    const defaultKws = isSolis
      ? extractDraftKeywords(solisSelectedDrafts)
          .slice(0, 3)
          .map((k) => k.term)
      : primarySelectedBook
        ? extractBookKeywords(primarySelectedBook, undefined, primaryBookHighlights)
            .filter((k) => k.source === 'title')
            .slice(0, 2)
            .map((k) => k.term)
        : [];
    setSelectedKeywords(defaultKws);
    const cacheTitle = isSolis
      ? solisSelectedDrafts[0]?.title || defaultKws[0] || ''
      : primarySelectedBook?.title || '';
    const cachedAside = cacheTitle ? loadCachedResearchAside(cacheTitle, defaultKws) : [];
    setExternalArticles((prev) => {
      const manualOnly = prev.filter(
        (a) => !a.id.startsWith('ext-auto-') && !a.id.startsWith('ext-web-')
      );
      if (cachedAside.length === 0) return manualOnly;
      const seen = new Set(manualOnly.map((a) => a.url));
      return [...manualOnly, ...cachedAside.filter((a) => !seen.has(a.url))].slice(0, 4);
    });
  }

  const handleToggleKeyword = (term: string) => {
    setSelectedKeywords((prev) =>
      prev.includes(term) ? prev.filter((k) => k !== term) : [...prev, term].slice(0, 8)
    );
  };

  const handleAddCustomKeyword = () => {
    const clean = customKeywordInput.trim().slice(0, 42);
    if (clean.length < 2) return;
    setCustomKeywordList((prev) =>
      prev.some((k) => k.toLowerCase() === clean.toLowerCase()) ? prev : [...prev, clean]
    );
    setSelectedKeywords((prev) =>
      prev.some((k) => k.toLowerCase() === clean.toLowerCase())
        ? prev
        : [...prev, clean].slice(0, 8)
    );
    setCustomKeywordInput('');
  };

  const handlePreviewVoice = async (voiceId: string, hostName: string) => {
    setErrorMessage(null);
    setPreviewingVoiceId(voiceId);
    try {
      await previewPodcastVoice(voiceId, hostName, geminiApiKey);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Voice preview failed.');
    } finally {
      setPreviewingVoiceId(null);
    }
  };

  const handleUploadEpisodeToTurso = async (ep: PodcastEpisode) => {
    setErrorMessage(null);
    setTursoUploadProgress({ phase: 'connecting', percent: 5, message: 'Preparing Turso upload…' });
    try {
      const res = await uploadPodcastEpisodeToTurso(ep, (p) => setTursoUploadProgress(p));
      await onSaveEpisode(res.episode);
      setStatusMessage(
        res.uploadedAudio
          ? `Uploaded "${res.episode.title}" + encrypted .wav audio to your Turso vault!`
          : `Uploaded "${res.episode.title}" script & show notes to your Turso vault!`
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Upload to Turso failed.');
    } finally {
      setTimeout(() => setTursoUploadProgress(null), 900);
    }
  };

  const handlePullEpisodeAudio = async (ep: PodcastEpisode) => {
    setErrorMessage(null);
    setPullingAudioId(ep.id);
    setPullAudioPercent(0);
    try {
      const blob = await pullPodcastAudioFromTurso(ep.id, (pct) => setPullAudioPercent(pct));
      if (!blob) {
        setErrorMessage('No encrypted .wav audio found in Turso for this episode yet.');
        return;
      }
      await onSaveEpisode({ ...ep, hasLocalAudio: true, cloudAudioSynced: true });
      setPlaybackMode('wav');
      setAudioRefreshSeq((n) => n + 1);
      setStatusMessage(`Downloaded & saved "${ep.title}" studio .wav locally from Turso!`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not pull audio from Turso.');
    } finally {
      setPullingAudioId(null);
    }
  };

  const handleAutoResearchBook = async () => {
    const targetTitle =
      primarySelectedBook?.title ||
      activeSeedDraft?.title ||
      writingEntries.find((e) => selectedEntryIds.includes(e.id))?.title ||
      selectedKeywords[0] ||
      '';
    if (!targetTitle && selectedKeywords.length === 0) {
      setErrorMessage('Select a book or add a keyword first so we know what to research.');
      return;
    }
    setErrorMessage(null);
    setIsAutoResearching(true);
    setStatusMessage(
      enableWebSearch && geminiApiKey?.trim()
        ? `Downloading Live Web Search research dossier for "${targetTitle}" & saving aside…`
        : `Downloading background research for "${targetTitle}" & selected keywords…`
    );
    try {
      const res = await downloadAndSaveWebResearch({
        bookTitle: targetTitle,
        author: primarySelectedBook?.author,
        keywords: selectedKeywords,
        geminiApiKey,
        useGoogleSearch: Boolean(enableWebSearch && geminiApiKey?.trim()),
      });
      if (res.articles.length === 0) {
        setStatusMessage(
          res.note ||
            'No matching public reference articles found — try selecting broader keywords or pasting an article URL.'
        );
      } else {
        setExternalArticles((prev) => {
          const existingUrls = new Set(prev.map((a) => a.url));
          const merged = [...prev];
          for (const item of res.articles) {
            if (!existingUrls.has(item.url) && merged.length < 3) {
              existingUrls.add(item.url);
              merged.push(item);
            }
          }
          return merged;
        });
        setStatusMessage(
          `Saved ${res.articles.length} research source${res.articles.length === 1 ? '' : 's'} aside for "${targetTitle}"${res.usedGoogleSearch ? ' (via Live Google Search)' : ''}. Ready to generate without timeouts!${res.note ? ` ${res.note}` : ''}`
        );
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Auto-research failed.');
    } finally {
      setIsAutoResearching(false);
    }
  };

  const selectedMetadataOnlyBooks = useMemo(() => {
    if (isSolis) return [];
    return books
      .filter((b) => selectedBookIds.includes(b.id))
      .filter((b) => {
        const info = bookAvailability[b.id];
        return info && info.status !== 'ready';
      });
  }, [books, selectedBookIds, bookAvailability, isSolis]);

  const handlePullBookFromTurso = async (book: Book) => {
    setErrorMessage(null);
    setHydratingBookId(book.id);
    setHydratePercent(1);
    setStatusMessage(`Pulling "${book.title}" from Turso DB into local storage…`);
    try {
      const res = await hydrateBookFromTurso(book.id, (pct) => setHydratePercent(pct));
      if (!res.ok) {
        setErrorMessage(res.error || 'Could not pull book from Turso DB.');
        setStatusMessage(null);
      } else {
        await refreshBookAvailability();
        setStatusMessage(`"${book.title}" is now cached in local DB — full chapter extraction unlocked.`);
      }
    } finally {
      setHydratingBookId(null);
      setHydratePercent(null);
    }
  };

  const handleTriggerAttachLocalFile = (bookId: string) => {
    attachTargetBookIdRef.current = bookId;
    attachFileInputRef.current?.click();
  };

  const handleLocalFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetId = attachTargetBookIdRef.current;
    e.target.value = '';
    if (!file || !targetId) return;
    setErrorMessage(null);
    setHydratingBookId(targetId);
    try {
      await hydrateBookFromLocalFile(targetId, file);
      await refreshBookAvailability();
      const targetTitle = books.find((b) => b.id === targetId)?.title || 'Book';
      setStatusMessage(`Saved "${file.name}" to local DB for "${targetTitle}" — full text extraction ready.`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to save file to local DB.');
    } finally {
      setHydratingBookId(null);
    }
  };

  const handleAddExternalUrl = async () => {
    const trimmed = externalUrlInput.trim();
    if (!trimmed) return;
    if (externalArticles.length >= 3) {
      setErrorMessage('You can attach up to 3 external article URLs per episode.');
      return;
    }
    if (externalArticles.some((a) => a.url === trimmed)) {
      setExternalUrlInput('');
      return;
    }
    setErrorMessage(null);
    setIsFetchingUrl(true);
    try {
      const article = await fetchExternalArticleForPodcast(trimmed);
      setExternalArticles((prev) => [...prev, article]);
      setExternalUrlInput('');
      setStatusMessage(
        `Added external source "${article.title}" (${(article.charCount / 1000).toFixed(1)}k chars extracted).`
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not fetch external URL.');
    } finally {
      setIsFetchingUrl(false);
    }
  };

  const handleUpdateTurn = useCallback(
    async (turnId: string, patch: Partial<PodcastTurn>) => {
      if (!activeEpisode) return;
      const nextTurns = activeEpisode.turns.map((t) => {
        if (t.id !== turnId) return t;
        const nextSpeaker = patch.speaker || t.speaker;
        return {
          ...t,
          ...patch,
          speakerName: patch.speaker
            ? nextSpeaker === 'hostB'
              ? activeEpisode.hostBName
              : activeEpisode.hostAName
            : t.speakerName,
        };
      });
      await onSaveEpisode({ ...activeEpisode, turns: nextTurns, updatedAt: Date.now() });
    },
    [activeEpisode, onSaveEpisode]
  );

  const handleDeleteTurn = useCallback(
    async (turnId: string) => {
      if (!activeEpisode || activeEpisode.turns.length <= 1) return;
      const nextTurns = activeEpisode.turns.filter((t) => t.id !== turnId);
      await onSaveEpisode({ ...activeEpisode, turns: nextTurns, updatedAt: Date.now() });
    },
    [activeEpisode, onSaveEpisode]
  );

  const handleAddTurn = useCallback(async () => {
    if (!activeEpisode) return;
    const last = activeEpisode.turns[activeEpisode.turns.length - 1];
    const nextSpeaker =
      FORMAT_META[activeEpisode.format].twoHost && last?.speaker === 'hostA' ? 'hostB' : 'hostA';
    const newTurn: PodcastTurn = {
      id: `turn-${Date.now()}`,
      speaker: nextSpeaker,
      speakerName: nextSpeaker === 'hostB' ? activeEpisode.hostBName : activeEpisode.hostAName,
      text: 'Add your own spoken reflection or question here…',
    };
    await onSaveEpisode({
      ...activeEpisode,
      turns: [...activeEpisode.turns, newTurn],
      updatedAt: Date.now(),
    });
    setEditingTurnId(newTurn.id);
  }, [activeEpisode, onSaveEpisode]);

  const handleDownloadWav = () => {
    if (!audioUrl || !activeEpisode) return;
    const a = document.createElement('a');
    a.href = audioUrl;
    a.download = `${activeEpisode.appOrigin}-${activeEpisode.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}.wav`;
    a.click();
  };

  const handleDownloadMarkdown = () => {
    if (!activeEpisode) return;
    const { filename, markdown } = buildPodcastMarkdownExport(activeEpisode);
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const toggleSelection = (list: string[], id: string, max: number): string[] => {
    if (list.includes(id)) return list.filter((x) => x !== id);
    if (list.length >= max) return [...list.slice(1), id];
    return [...list, id];
  };

  return (
    <div
      data-testid="podcast-studio-view"
      className="h-full overflow-y-auto px-3 sm:px-6 py-4 sm:py-6 max-w-6xl mx-auto space-y-5 text-xs text-[var(--text-normal)]"
    >
      {/* Hidden HTML5 audio element for rendered WAV episodes */}
      {audioUrl && (
        <audio
          ref={audioRef}
          src={audioUrl}
          onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
          onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || activeEpisode?.durationSec || 0)}
          onEnded={() => setIsPlaying(false)}
          className="hidden"
        />
      )}

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[var(--accent)]/15 border border-[var(--accent)]/30 text-[var(--accent)] flex items-center justify-center shrink-0">
            <Headphones className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-base sm:text-lg font-bold text-[var(--text-normal)]">
              {isSolis ? 'Solis Podcast Studio' : 'Lunaris Audio Briefings'}
            </h1>
            <p className="text-[11px] text-[var(--text-muted)]">
              {isSolis
                ? 'Expand your drafts into 1- or 2-host audio reflections with insights, blind spots & follow-up prompts.'
                : 'Spoiler-free “Previously On…” catch-ups and 2-host Book Club discussions across your highlights.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* AI Studio / RSS Feeds Switcher */}
          <div
            role="tablist"
            aria-label="Podcast workspace mode"
            className="flex items-center gap-1 p-1 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-subtle)]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={studioTab === 'studio'}
              data-testid="podcast-tab-studio"
              onClick={() => setStudioTab('studio')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1.5 transition-colors ${
                studioTab === 'studio'
                  ? 'bg-[var(--accent)] text-white'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-normal)]'
              }`}
            >
              <Sparkles className="w-3 h-3" aria-hidden="true" />
              <span>AI Studio</span>
            </button>
            {isSolis && (
              <button
                type="button"
                role="tab"
                aria-selected={studioTab === 'talk'}
                data-testid="podcast-tab-talk"
                onClick={() => setStudioTab('talk')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1.5 transition-colors ${
                  studioTab === 'talk'
                    ? 'bg-[var(--accent)] text-white'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-normal)]'
                }`}
              >
                <Mic className="w-3 h-3" aria-hidden="true" />
                <span>Talk It Out</span>
              </button>
            )}
            <button
              type="button"
              role="tab"
              aria-selected={studioTab === 'feeds'}
              data-testid="podcast-tab-feeds"
              onClick={() => setStudioTab('feeds')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1.5 transition-colors ${
                studioTab === 'feeds'
                  ? 'bg-[var(--accent)] text-white'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-normal)]'
              }`}
            >
              <Rss className="w-3 h-3" aria-hidden="true" />
              <span>Feeds</span>
              {rssUnreadCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-rose-500 text-white text-[10px] font-bold">
                  {rssUnreadCount}
                </span>
              )}
            </button>
          </div>

          {/* All / Lunaris / Solis Filter Pill (shown on AI Studio tab) */}
          {studioTab === 'studio' && (
            <div
              role="group"
              aria-label="Filter episodes by app origin"
              className="flex items-center gap-1 p-1 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-subtle)]"
            >
              {(['all', 'lunaris', 'solis'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setOriginFilter(f)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium capitalize transition-colors ${
                    originFilter === f
                      ? 'bg-[var(--accent)] text-white'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-normal)]'
                  }`}
                >
                  {f === 'all' ? 'All' : f === 'lunaris' ? '☾ Lunaris' : '☀ Solis'}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Solis "Talk It Out" 1-on-1 Live Curious Interviewer Tab */}
      {isSolis && studioTab === 'talk' && (
        <TalkItOutPanel
          draftId={solisSelectedDrafts[0]?.id}
          draftTitle={solisSelectedDrafts[0]?.title || 'Untitled Reflection'}
          draftText={solisSelectedDrafts[0]?.content || ''}
          writingEntries={writingEntries}
          highlights={highlights}
          savedResearch={externalArticles}
          geminiApiKey={geminiApiKey}
          gateState={effectiveGateState}
          onGateChange={handleEffectiveGateChange}
          onInsertIntoDraft={(text) => {
            if (onStartFollowUpDraft) {
              const baseTitle = solisSelectedDrafts[0]?.title || 'Talk It Out Reflection';
              onStartFollowUpDraft(baseTitle, text.trim());
            }
          }}
        />
      )}

      {/* External RSS Podcast & Website Feeds Panel (kept mounted so audio persists in Mini-Player) */}
      <div className={studioTab === 'feeds' ? 'flex-1 min-h-[600px]' : 'hidden'}>
        <RssFeedsPanel
          appOrigin={appOrigin}
          geminiApiKey={geminiApiKey}
          onUnreadCountChange={setRssUnreadCount}
          onConvertToAiPodcast={(title, text) => {
            setActiveSeedDraft({ id: `rss_${Date.now()}`, title, content: text });
            setIncludeSeedDraft(true);
            setStudioTab('studio');
            setStatusMessage(
              `Loaded RSS post "${title}" into AI Studio — tap Generate Script & Insights to synthesize an episode.`
            );
          }}
          onStartFollowUpDraft={onStartFollowUpDraft}
          onReflectInSolis={onReflectInSolis}
          onSaveToVault={onSaveToVault}
          onActivePlaybackChange={onActivePlaybackChange}
        />
      </div>

      <div className={studioTab === 'studio' ? 'space-y-5' : 'hidden'}>
      {/* Composer Card */}
      <section className="rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-subtle)] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold text-xs uppercase tracking-wider text-[var(--text-faint)]">
            1. Choose Format, Length &amp; Exact Sources
          </div>
          <label className="flex items-center gap-2 cursor-pointer text-[11px] text-[var(--text-muted)]">
            <span>Auto-render .wav</span>
            <input
              type="checkbox"
              {...({ switch: '' } as Record<string, string>)}
              checked={autoRenderAudio}
              onChange={(e) => setAutoRenderAudio(e.target.checked)}
              disabled={!geminiApiKey?.trim()}
            />
          </label>
        </div>

        {/* Format + Length Controls */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <span className="text-[10px] font-mono uppercase text-[var(--text-faint)]">Show Format</span>
            <div className="flex flex-wrap gap-1.5">
              {availableFormats.map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  onClick={() => {
                    setFormat(fmt);
                    const rec = getRecommendedVoicesForHosts(
                      FORMAT_META[fmt].defaultHostA,
                      FORMAT_META[fmt].defaultHostB,
                      FORMAT_META[fmt].twoHost
                    );
                    setHostAVoice(rec.voiceA);
                    setHostBVoice(rec.voiceB);
                  }}
                  data-testid={`format-btn-${fmt}`}
                  className={`px-3 py-1.5 rounded-xl border text-xs font-medium transition-colors ${
                    format === fmt
                      ? 'bg-[var(--accent)] text-white border-[var(--accent)]'
                      : 'bg-[var(--bg-primary)] text-[var(--text-muted)] border-[var(--border-subtle)] hover:text-[var(--text-normal)]'
                  }`}
                >
                  {FORMAT_META[fmt].shortLabel}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-[var(--text-muted)]">{FORMAT_META[format].description}</p>
          </div>

          <div className="space-y-1.5">
            <span className="text-[10px] font-mono uppercase text-[var(--text-faint)]">Episode Length &amp; Studio Voices</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['short', 'Short (~2m)'],
                  ['standard', 'Standard (~5m)'],
                  ['deep', 'Deep (~8–10m)'],
                ] as const
              ).map(([lenKey, lenLabel]) => (
                <button
                  key={lenKey}
                  type="button"
                  onClick={() => setLength(lenKey)}
                  className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-medium transition-colors ${
                    length === lenKey
                      ? 'bg-[var(--accent)] text-white border-[var(--accent)]'
                      : 'bg-[var(--bg-primary)] text-[var(--text-muted)] border-[var(--border-subtle)]'
                  }`}
                >
                  {lenLabel}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <div className="flex items-center gap-1 text-[11px]">
                <span className="text-[var(--text-faint)] font-medium">
                  {FORMAT_META[format].defaultHostA}:
                </span>
                <select
                  aria-label={`${FORMAT_META[format].defaultHostA} voice`}
                  value={hostAVoice}
                  onChange={(e) => {
                    const nextA = e.target.value;
                    setHostAVoice(nextA);
                    if (FORMAT_META[format].twoHost && nextA === hostBVoice) {
                      const nextOpt = PODCAST_VOICES.find((v) => v.id === nextA);
                      const fallback =
                        PODCAST_VOICES.find((v) => v.id !== nextA && v.gender !== nextOpt?.gender)?.id ||
                        PODCAST_VOICES.find((v) => v.id !== nextA)?.id ||
                        'Charon';
                      setHostBVoice(fallback);
                    }
                  }}
                  className="px-2 py-1 rounded-lg bg-[var(--bg-primary)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-normal)]"
                >
                  {PODCAST_VOICES.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label} ({v.gender === 'female' ? '♀' : '♂'}) — {v.vibe}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={previewingVoiceId !== null}
                  onClick={() => void handlePreviewVoice(hostAVoice, FORMAT_META[format].defaultHostA)}
                  title={`Audition ${FORMAT_META[format].defaultHostA}'s voice (${hostAVoice})`}
                  className="p-1 rounded-lg bg-[var(--bg-primary)] hover:bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] text-[var(--accent)] disabled:opacity-45"
                >
                  {previewingVoiceId === hostAVoice ? (
                    <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                  ) : (
                    <Volume2 className="w-3 h-3" aria-hidden="true" />
                  )}
                </button>
              </div>

              {FORMAT_META[format].twoHost && (
                <div className="flex items-center gap-1 text-[11px]">
                  <span className="text-[var(--text-faint)] font-medium">
                    {FORMAT_META[format].defaultHostB}:
                  </span>
                  <select
                    aria-label={`${FORMAT_META[format].defaultHostB} voice`}
                    value={hostBVoice}
                    onChange={(e) => {
                      const nextB = e.target.value;
                      setHostBVoice(nextB);
                      if (nextB === hostAVoice) {
                        const nextOpt = PODCAST_VOICES.find((v) => v.id === nextB);
                        const fallback =
                          PODCAST_VOICES.find((v) => v.id !== nextB && v.gender !== nextOpt?.gender)?.id ||
                          PODCAST_VOICES.find((v) => v.id !== nextB)?.id ||
                          'Sulafat';
                        setHostAVoice(fallback);
                      }
                    }}
                    className="px-2 py-1 rounded-lg bg-[var(--bg-primary)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-normal)]"
                  >
                    {PODCAST_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label} ({v.gender === 'female' ? '♀' : '♂'}) — {v.vibe}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={previewingVoiceId !== null}
                    onClick={() => void handlePreviewVoice(hostBVoice, FORMAT_META[format].defaultHostB)}
                    title={`Audition ${FORMAT_META[format].defaultHostB}'s voice (${hostBVoice})`}
                    className="p-1 rounded-lg bg-[var(--bg-primary)] hover:bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] text-[var(--accent)] disabled:opacity-45"
                  >
                    {previewingVoiceId === hostBVoice ? (
                      <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                    ) : (
                      <Volume2 className="w-3 h-3" aria-hidden="true" />
                    )}
                  </button>
                </div>
              )}
            </div>

            {!isSolis && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="text-[10px] font-mono uppercase text-[var(--text-faint)] mr-1">
                  Book Focus:
                </span>
                {(
                  [
                    ['up-to-progress', 'Up to Progress'],
                    ['recent-section', 'Recent Chapters'],
                    ['full-book', 'Full Book'],
                  ] as const
                ).map(([scopeKey, scopeLabel]) => {
                  const disabled = format === 'previously-on' && scopeKey === 'full-book';
                  const active =
                    (format === 'previously-on' && bookScope === 'full-book'
                      ? 'up-to-progress'
                      : bookScope) === scopeKey;
                  return (
                    <button
                      key={scopeKey}
                      type="button"
                      disabled={disabled}
                      onClick={() => setBookScope(scopeKey)}
                      title={
                        disabled
                          ? 'Full Book is disabled in Spoiler-Free "Previously On…" mode'
                          : `Extract real book text from: ${scopeLabel}`
                      }
                      className={`px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors disabled:opacity-40 ${
                        active
                          ? 'bg-[var(--accent)]/20 text-[var(--accent)] border-[var(--accent)]/50'
                          : 'bg-[var(--bg-primary)] text-[var(--text-muted)] border-[var(--border-subtle)] hover:text-[var(--text-normal)]'
                      }`}
                    >
                      {scopeLabel}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Compact User-Selectable Source & Suggestion Picker (No Overload) */}
        <div className="p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-subtle)] space-y-2.5">
          {isSolis ? (
            <>
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[var(--text-normal)]">
                  Select Drafts to Include (pick up to 5)
                </span>
                <span className="text-[10px] text-[var(--text-faint)]">
                  {(activeSeedDraft && includeSeedDraft ? 1 : 0) + selectedEntryIds.length} selected
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {activeSeedDraft && (
                  <label className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--accent)]/15 border border-[var(--accent)]/40 cursor-pointer text-[11px]">
                    <input
                      type="checkbox"
                      checked={includeSeedDraft}
                      onChange={(e) => setIncludeSeedDraft(e.target.checked)}
                    />
                    <span className="font-medium truncate max-w-[180px]">
                      Active Draft: {activeSeedDraft.title || 'Untitled'}
                    </span>
                  </label>
                )}
                {writingEntries.slice(0, 6).map((entry) => {
                  const checked = selectedEntryIds.includes(entry.id);
                  return (
                    <label
                      key={entry.id}
                      className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg border cursor-pointer text-[11px] transition-colors ${
                        checked
                          ? 'bg-[var(--accent)]/15 border-[var(--accent)]/50 text-[var(--text-normal)]'
                          : 'bg-[var(--bg-secondary)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => setSelectedEntryIds((prev) => toggleSelection(prev, entry.id, 5))}
                      />
                      <span className="truncate max-w-[170px]">{entry.title || 'Untitled Reflection'}</span>
                    </label>
                  );
                })}
                {!activeSeedDraft && writingEntries.length === 0 && (
                  <span className="text-[11px] text-[var(--text-faint)]">
                    No saved drafts yet — tap Generate to create a starter reflective episode, or write in Studio first.
                  </span>
                )}
              </div>

              {/* Solis Source Depth Meter & Thin-Draft Spark Guardrail */}
              {solisSelectedDrafts.length > 0 && (
                <div className="p-2.5 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-subtle)] space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-semibold text-[var(--text-normal)]">
                      Source Depth: {solisTotalWords} words
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-medium border ${
                        solisTotalWords < 45
                          ? 'bg-amber-950/50 text-amber-300 border-amber-700/45'
                          : solisTotalWords < 140
                            ? 'bg-sky-950/50 text-sky-300 border-sky-700/45'
                            : 'bg-emerald-950/50 text-emerald-300 border-emerald-700/45'
                      }`}
                    >
                      {solisTotalWords < 45
                        ? 'Seed Spark (<45w) · Spark Mode Active'
                        : solisTotalWords < 140
                          ? 'Compact Note · Sweet spot for 3–5m'
                          : 'Rich Draft · Ready for any length'}
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-[var(--bg-primary)] overflow-hidden">
                    <div
                      className={`h-full transition-all ${
                        solisTotalWords < 45
                          ? 'bg-amber-400'
                          : solisTotalWords < 140
                            ? 'bg-sky-400'
                            : 'bg-emerald-400'
                      }`}
                      style={{ width: `${Math.max(8, Math.min(100, Math.round((solisTotalWords / 180) * 100)))}%` }}
                    />
                  </div>
                  {solisTotalWords < 120 && length === 'deep' && externalArticles.length === 0 ? (
                    <div className="flex items-start gap-1.5 text-[11px] text-amber-200 pt-0.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>
                        Deep (~10 min) on a {solisTotalWords}-word spark works much better if you click <strong>Download Research &amp; Save Aside</strong> below (or switch to Short ~3m) so hosts expand with outside studies rather than fluff.
                      </span>
                    </div>
                  ) : (
                    <p className="text-[10px] text-[var(--text-faint)]">
                      {solisTotalWords < 120
                        ? 'Spark Expansion Mode is active — hosts treat your short note as a live hypothesis, steelman it, stress-test counter-examples, and give you next-paragraph hooks.'
                        : 'Strong draft density — pair with Stage-1 saved research or Talk It Out to stress-test your argument.'}
                    </p>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[var(--text-normal)]">
                  {format === 'previously-on'
                    ? 'Pick 1 Book for Spoiler-Free Catch-Up'
                    : 'Pick 1–3 Books for Book Club Synthesis'}
                </span>
                {format === 'previously-on' && selectedBookIds[0] && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-950/50 border border-emerald-700/40 text-emerald-300 text-[10px]">
                    <ShieldCheck className="w-3 h-3" aria-hidden="true" />
                    Spoiler-Free Cap Active
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {activeSeedDraft && (
                  <label className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--accent)]/15 border border-[var(--accent)]/40 cursor-pointer text-[11px]">
                    <input
                      type="checkbox"
                      checked={includeSeedDraft}
                      onChange={(e) => setIncludeSeedDraft(e.target.checked)}
                    />
                    <span className="font-medium truncate max-w-[200px]">
                      RSS / Article: {activeSeedDraft.title || 'Untitled'}
                    </span>
                  </label>
                )}
                {books.slice(0, 8).map((b) => {
                  const checked = selectedBookIds.includes(b.id);
                  const avail = bookAvailability[b.id];
                  const isMetaOnly = avail && avail.status !== 'ready';
                  return (
                    <label
                      key={b.id}
                      title={avail?.detail || b.title}
                      className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg border cursor-pointer text-[11px] transition-colors ${
                        checked
                          ? 'bg-[var(--accent)]/15 border-[var(--accent)]/50 text-[var(--text-normal)]'
                          : 'bg-[var(--bg-secondary)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                      }`}
                    >
                      <input
                        type={format === 'previously-on' ? 'radio' : 'checkbox'}
                        name="lunaris-briefing-book"
                        checked={checked}
                        onChange={() =>
                          setSelectedBookIds((prev) =>
                            format === 'previously-on' ? [b.id] : toggleSelection(prev, b.id, 3)
                          )
                        }
                      />
                      <span className="truncate max-w-[165px]">{b.title}</span>
                      <span className="text-[10px] font-mono opacity-60">
                        {Math.round((b.progress || 0) * 100)}%
                      </span>
                      {avail && (
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-mono ${
                            isMetaOnly
                              ? 'bg-amber-950/60 text-amber-300 border border-amber-700/40'
                              : 'bg-emerald-950/50 text-emerald-300 border border-emerald-700/35'
                          }`}
                        >
                          {avail.status === 'ready'
                            ? 'In DB'
                            : avail.status === 'audio-no-transcript'
                              ? 'No Transcript'
                              : 'Meta Only'}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>

              {/* Hidden file picker for hydrating a metadata-only book into local IndexedDB */}
              <input
                ref={attachFileInputRef}
                type="file"
                accept=".epub,.pdf,.md,.txt,application/epub+zip,application/pdf,text/plain,text/markdown"
                className="hidden"
                onChange={(e) => void handleLocalFileSelected(e)}
              />

              {/* Metadata-Only Book Warning & One-Click DB Hydration */}
              {selectedMetadataOnlyBooks.length > 0 && (
                <div className="p-2.5 rounded-xl bg-amber-950/30 border border-amber-700/45 space-y-2">
                  <div className="flex items-start gap-2 text-[11px] text-amber-200">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="space-y-0.5">
                      <div className="font-semibold">
                        Metadata-Only Book Detected ({selectedMetadataOnlyBooks.length})
                      </div>
                      <p className="text-[11px] text-amber-200/80">
                        Full book text isn&apos;t in this device&apos;s IndexedDB yet, so hosts can only see metadata/highlights.
                        Pull it into local DB or enable External Sources below for a real deep discussion.
                      </p>
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    {selectedMetadataOnlyBooks.map((b) => {
                      const info = bookAvailability[b.id];
                      const busy = hydratingBookId === b.id;
                      return (
                        <div
                          key={b.id}
                          className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--bg-secondary)]/80 border border-[var(--border-subtle)] text-[11px]"
                        >
                          <div className="min-w-0">
                            <span className="font-medium text-[var(--text-normal)] truncate block max-w-[220px]">
                              {b.title}
                            </span>
                            <span className="text-[10px] text-[var(--text-faint)]">
                              {info?.detail}
                            </span>
                          </div>
                          {info?.status === 'metadata-only' && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handlePullBookFromTurso(b)}
                                className="px-2 py-1 rounded-lg bg-sky-600/20 hover:bg-sky-600/30 border border-sky-500/40 text-sky-200 text-[10px] font-medium flex items-center gap-1 disabled:opacity-50"
                              >
                                {busy && hydratePercent !== null ? (
                                  <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                                ) : (
                                  <CloudDownload className="w-3 h-3" aria-hidden="true" />
                                )}
                                <span>
                                  {busy && hydratePercent !== null
                                    ? `Pulling ${hydratePercent}%`
                                    : 'Pull from Turso DB'}
                                </span>
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleTriggerAttachLocalFile(b.id)}
                                className="px-2 py-1 rounded-lg bg-[var(--bg-primary)] hover:bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] text-[var(--text-normal)] text-[10px] font-medium flex items-center gap-1 disabled:opacity-50"
                              >
                                <Upload className="w-3 h-3" aria-hidden="true" />
                                <span>Attach Local File</span>
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}

          {/* Selectable Book-Name / Draft-Body Concept Keywords (Steers Both Script & Stage-1 Research) */}
          {(keywordCandidates.length > 0 || primarySelectedBook || isSolis) && (
            <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-[var(--text-normal)] flex items-center gap-1.5">
                  <Tag className="w-3.5 h-3.5 text-[var(--accent)]" aria-hidden="true" />
                  <span>
                    {isSolis
                      ? 'Draft Concept Chips (Steers Stage-1 Research & Expansion Angles)'
                      : 'Book Name & Topic Keywords (Select Focus Angles)'}
                  </span>
                </span>
                <span className="text-[10px] text-[var(--text-faint)]">
                  {selectedKeywords.length} selected (up to 8)
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {keywordCandidates.map((kw) => {
                  const active = selectedKeywords.includes(kw.term);
                  return (
                    <button
                      key={`${kw.source}-${kw.term}`}
                      type="button"
                      onClick={() => handleToggleKeyword(kw.term)}
                      title={
                        kw.source === 'title'
                          ? isSolis
                            ? 'Extracted from your draft title — click to focus & research'
                            : 'Extracted from the book name/author — click to focus & research'
                          : kw.source === 'book'
                            ? isSolis
                              ? 'Extracted from your draft text, [[wikilinks]], or #tags'
                              : 'Extracted from your local DB book text — click to focus & research'
                            : 'Custom focus keyword'
                      }
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-medium transition-colors ${
                        active
                          ? 'bg-[var(--accent)]/20 text-[var(--accent)] border-[var(--accent)]/55'
                          : 'bg-[var(--bg-secondary)] text-[var(--text-muted)] border-[var(--border-subtle)] hover:text-[var(--text-normal)]'
                      }`}
                    >
                      <span>{kw.term}</span>
                      <span className="text-[8px] font-mono uppercase opacity-65">
                        {kw.source === 'title'
                          ? isSolis
                            ? 'title'
                            : 'name'
                          : kw.source === 'book'
                            ? isSolis
                              ? 'draft'
                              : 'book'
                            : 'custom'}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={customKeywordInput}
                  onChange={(e) => setCustomKeywordInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddCustomKeyword();
                    }
                  }}
                  placeholder={
                    isSolis
                      ? 'Add your own concept or research angle for this draft…'
                      : 'Add your own focus keyword or angle from the book…'
                  }
                  className="flex-1 px-2.5 py-1 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-normal)] placeholder:text-[var(--text-faint)]"
                />
                <button
                  type="button"
                  disabled={customKeywordInput.trim().length < 2}
                  onClick={handleAddCustomKeyword}
                  className="px-2 py-1 rounded-lg bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-normal)] disabled:opacity-45"
                >
                  + Keyword
                </button>
              </div>
            </div>
          )}

          {/* External Sources & Live Web Research (Opt-In Podcast Research Desk) */}
          <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-[var(--text-normal)] flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5 text-[var(--accent)]" aria-hidden="true" />
                <span>External Sources &amp; Auto-Research</span>
              </span>
              <div className="flex flex-wrap items-center gap-3">
                <label
                  className={`flex items-center gap-1.5 text-[11px] ${
                    format === 'previously-on' ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                  }`}
                  title={
                    format === 'previously-on'
                      ? 'Disabled on Spoiler-Free "Previously On…" to prevent spoilers.'
                      : 'Automatically download & save background reference research for your title and selected concept keywords before generating.'
                  }
                >
                  <input
                    type="checkbox"
                    disabled={format === 'previously-on'}
                    checked={autoResearchOnGenerate && format !== 'previously-on'}
                    onChange={(e) => setAutoResearchOnGenerate(e.target.checked)}
                  />
                  <span className="text-[var(--text-muted)]">
                    {isSolis ? 'Auto-lookup concepts' : 'Auto-lookup book & keywords'}
                  </span>
                </label>
                <label
                  className={`flex items-center gap-1.5 text-[11px] ${
                    !geminiApiKey?.trim() || format === 'previously-on'
                      ? 'opacity-50 cursor-not-allowed'
                      : 'cursor-pointer'
                  }`}
                  title={
                    format === 'previously-on'
                      ? 'Live Web Search is disabled on Spoiler-Free "Previously On…" to prevent spoilers.'
                      : !geminiApiKey?.trim()
                        ? 'Add your BYOK Gemini key in Settings to enable Live Web Research.'
                        : 'Let Gemini search the live web for author context, reviews, and related ideas.'
                  }
                >
                  <input
                    type="checkbox"
                    disabled={!geminiApiKey?.trim() || format === 'previously-on'}
                    checked={enableWebSearch && format !== 'previously-on'}
                    onChange={(e) => setEnableWebSearch(e.target.checked)}
                  />
                  <span className="text-[var(--text-muted)]">Live Google Search (Paid Gemini)</span>
                </label>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={isAutoResearching || format === 'previously-on' || externalArticles.length >= 3}
                onClick={() => void handleAutoResearchBook()}
                title={
                  format === 'previously-on'
                    ? 'External lookup is disabled in spoiler-free mode.'
                    : 'Automatically find verified background info for the book name and selected keywords'
                }
                className="px-2.5 py-1.5 rounded-lg bg-[var(--accent)]/15 hover:bg-[var(--accent)]/25 border border-[var(--accent)]/40 text-[11px] font-medium text-[var(--accent)] flex items-center gap-1.5 disabled:opacity-45 shrink-0"
              >
                {isAutoResearching ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Search className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>Download Research &amp; Save Aside</span>
              </button>

              <div className="relative flex-1 min-w-[200px]">
                <Link2
                  className="w-3.5 h-3.5 text-[var(--text-faint)] absolute left-2.5 top-1/2 -translate-y-1/2"
                  aria-hidden="true"
                />
                <input
                  type="url"
                  value={externalUrlInput}
                  onChange={(e) => setExternalUrlInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleAddExternalUrl();
                    }
                  }}
                  placeholder="Or paste an HTTPS article, review, essay, or Wikipedia URL…"
                  className="w-full pl-8 pr-2.5 py-1.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-normal)] placeholder:text-[var(--text-faint)]"
                />
              </div>
              <button
                type="button"
                disabled={isFetchingUrl || !externalUrlInput.trim() || externalArticles.length >= 3}
                onClick={() => void handleAddExternalUrl()}
                className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-normal)] flex items-center gap-1 disabled:opacity-45 shrink-0"
              >
                {isFetchingUrl ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>Add URL</span>
              </button>
            </div>

            {externalArticles.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {externalArticles.map((art) => (
                  <span
                    key={art.id}
                    className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[var(--accent)]/12 border border-[var(--accent)]/35 text-[10px] text-[var(--text-normal)]"
                  >
                    <Globe className="w-3 h-3 text-[var(--accent)]" aria-hidden="true" />
                    <span className="truncate max-w-[180px]">{art.title}</span>
                    <span className="font-mono text-[var(--text-faint)]">
                      {(art.charCount / 1000).toFixed(1)}k
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setExternalArticles((prev) => prev.filter((item) => item.id !== art.id))
                      }
                      aria-label={`Remove ${art.title}`}
                      className="hover:text-rose-400"
                    >
                      <X className="w-3 h-3" aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Optional Selectable Highlights Drawer */}
          {suggestedHighlights.length > 0 && (
            <div className="pt-2 border-t border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => setShowHighlightPicker((s) => !s)}
                className="text-[11px] text-[var(--accent)] hover:underline font-medium"
              >
                {showHighlightPicker
                  ? `Hide highlight selector (${selectedHighlightIds.length} chosen)`
                  : `+ Optionally pick specific highlights to weave in (${selectedHighlightIds.length} selected)`}
              </button>
              {showHighlightPicker && (
                <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-36 overflow-y-auto pr-1">
                  {suggestedHighlights.map((hl) => {
                    const checked = selectedHighlightIds.includes(hl.id);
                    return (
                      <label
                        key={hl.id}
                        className={`flex items-start gap-2 p-2 rounded-lg border cursor-pointer text-[11px] ${
                          checked
                            ? 'bg-[var(--accent)]/15 border-[var(--accent)]/50'
                            : 'bg-[var(--bg-secondary)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          className="mt-0.5 shrink-0"
                          checked={checked}
                          onChange={() =>
                            setSelectedHighlightIds((prev) => toggleSelection(prev, hl.id, 6))
                          }
                        />
                        <span className="line-clamp-2">&ldquo;{hl.text}&rdquo;</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Generate CTA + Status */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={isGeneratingScript || Boolean(renderProgress)}
              onClick={() => void handleGenerateScript()}
              data-testid="generate-podcast-script-btn"
              className="touch-target sm:min-h-0 px-4 py-2 rounded-xl bg-[var(--accent)] hover:opacity-90 text-white font-semibold flex items-center gap-2 transition-opacity disabled:opacity-50"
            >
              {isGeneratingScript ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="w-4 h-4" aria-hidden="true" />
              )}
              <span>{isGeneratingScript ? 'Crafting Multi-Act Script…' : 'Generate Script & Insights'}</span>
            </button>

            {geminiApiKey?.trim() && (
              <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoRenderAudio}
                  onChange={(e) => setAutoRenderAudio(e.target.checked)}
                />
                <span>Auto-render 2-voice Studio .wav</span>
              </label>
            )}
          </div>

          <span className="text-[11px] text-[var(--text-faint)]">
            {geminiApiKey?.trim()
              ? 'BYOK Gemini 3.8 Flash + Studio Multi-Speaker WAV ready'
              : 'No Gemini key — offline script synthesis + Device Voice playback active'}
          </span>
        </div>

        {statusMessage && (
          <div
            role="status"
            data-testid="podcast-status-banner"
            className="px-3 py-2 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-subtle)] text-[11px] text-emerald-400 flex items-center justify-between gap-2"
          >
            <span>{statusMessage}</span>
            <button type="button" onClick={() => setStatusMessage(null)} aria-label="Dismiss status">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        {errorMessage && (
          <div
            role="alert"
            className="px-3 py-2 rounded-xl bg-rose-950/30 border border-rose-800/50 text-[11px] text-rose-300 flex items-center justify-between gap-2"
          >
            <span>{errorMessage}</span>
            <button type="button" onClick={() => setErrorMessage(null)} aria-label="Dismiss error">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </section>

      {/* Main Split: Episodes Library (Left) + Workbench & Synced Player (Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Saved Episodes List */}
        <aside className="lg:col-span-4 space-y-2">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-faint)] px-1">
            Saved Episodes ({filteredEpisodes.length})
          </div>
          {filteredEpisodes.length === 0 ? (
            <div className="p-5 rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-center text-[var(--text-muted)] space-y-1">
              <Headphones className="w-6 h-6 mx-auto opacity-40" aria-hidden="true" />
              <p className="font-medium">No episodes yet</p>
              <p className="text-[11px] text-[var(--text-faint)]">
                Generate your first script above — works offline with zero setup.
              </p>
            </div>
          ) : (
            <div className="space-y-2 max-h-[540px] overflow-y-auto pr-1">
              {filteredEpisodes.map((ep) => {
                const selected = ep.id === activeEpisode?.id;
                return (
                  <div
                    key={ep.id}
                    onClick={() => setSelectedEpisodeId(ep.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => e.key === 'Enter' && setSelectedEpisodeId(ep.id)}
                    className={`p-3 rounded-xl border cursor-pointer transition-colors space-y-1.5 ${
                      selected
                        ? 'bg-[var(--accent)]/12 border-[var(--accent)]/60'
                        : 'bg-[var(--bg-secondary)] border-[var(--border-subtle)] hover:border-[var(--accent)]/40'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-semibold text-[var(--text-normal)] line-clamp-2">
                        {ep.title}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (ep.id === activeEpisode?.id) handleStopAll();
                          void onDeleteEpisode(ep.id);
                        }}
                        aria-label={`Delete ${ep.title}`}
                        className="p-1 rounded-lg hover:bg-rose-500/12 text-[var(--text-faint)] hover:text-rose-500 transition-colors shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
                      <span className="px-1.5 py-0.5 rounded bg-[var(--bg-primary)] border border-[var(--border-subtle)]">
                        {ep.appOrigin === 'solis' ? '☀ Solis' : '☾ Lunaris'} · {FORMAT_META[ep.format].shortLabel}
                      </span>
                      <span>{ep.turns.length} turns</span>
                      {ep.hasLocalAudio && (
                        <span className="text-emerald-500 font-semibold">· .wav ({formatSec(ep.durationSec)})</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </aside>

        {/* Active Episode Player, Show Notes & Editable Transcript */}
        <div className="lg:col-span-8 space-y-4">
          {activeEpisode ? (
            <>
              {/* Player & Audio Render Bar */}
              <div className="rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-subtle)] p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <h2 className="text-sm sm:text-base font-bold text-[var(--text-normal)]">
                      {activeEpisode.title}
                    </h2>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)]">
                      <span className="inline-flex items-center gap-1">
                        <Users className="w-3 h-3" aria-hidden="true" />
                        {activeEpisode.hostAName}
                        {FORMAT_META[activeEpisode.format].twoHost ? ` & ${activeEpisode.hostBName}` : ''}
                      </span>
                      <span className="font-mono text-[10px] text-[var(--text-faint)]">
                        {countEpisodeWords(activeEpisode.turns)} words · {activeEpisode.turns.length} turns
                      </span>
                      {audioUrl ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/12 border border-emerald-500/35 text-emerald-500 text-[10px] font-semibold">
                          Studio WAV ({activeEpisode.hostAVoice}
                          {FORMAT_META[activeEpisode.format].twoHost ? ` & ${activeEpisode.hostBVoice}` : ''})
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/12 border border-amber-500/35 text-amber-500 text-[10px] font-medium">
                          Browser Preview Voice · Render .wav for Gemini Studio Voices
                        </span>
                      )}
                      <span
                        title="Saved automatically to this device's IndexedDB & localStorage"
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--bg-primary)] border border-[var(--border-subtle)] text-[var(--text-faint)] text-[10px] font-medium"
                      >
                        <HardDrive className="w-3 h-3" aria-hidden="true" />
                        <span>{audioUrl ? 'Saved Locally (Script + .wav)' : 'Saved Locally'}</span>
                      </span>
                      {activeEpisode.showNotes.spoilerCapLabel && (
                        <span
                          data-testid="spoiler-free-badge"
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/12 border border-emerald-500/35 text-emerald-500 text-[10px] font-medium"
                        >
                          <ShieldCheck className="w-3 h-3" aria-hidden="true" />
                          {activeEpisode.showNotes.spoilerCapLabel}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Export, Render & Turso Sync Actions */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {renderProgress ? (
                      <button
                        type="button"
                        onClick={() => renderAbortRef.current?.abort()}
                        className="px-3 py-1.5 rounded-lg bg-rose-500/12 border border-rose-500/35 text-rose-500 font-medium text-[11px]"
                      >
                        Cancel Render
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleRenderAudio(activeEpisode)}
                        disabled={!geminiApiKey?.trim()}
                        title={
                          geminiApiKey?.trim()
                            ? 'Synthesize multi-voice .wav via BYOK Gemini TTS'
                            : 'Add a personal Gemini API key in Settings to render .wav audio'
                        }
                        className="px-3 py-1.5 rounded-lg bg-[var(--accent)] hover:opacity-90 text-white font-semibold text-[11px] flex items-center gap-1.5 disabled:opacity-45"
                      >
                        <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{audioUrl ? 'Re-render .wav' : 'Render Audio (.wav)'}</span>
                      </button>
                    )}

                    {/* 1-Click Upload Episode (+ Encrypted .wav if rendered) to BYOK Turso */}
                    <button
                      type="button"
                      data-testid="upload-episode-turso-btn"
                      disabled={Boolean(tursoUploadProgress)}
                      onClick={() => void handleUploadEpisodeToTurso(activeEpisode)}
                      title="Encrypt and upload this episode script & rendered .wav audio to your personal Turso DB"
                      className="px-2.5 py-1.5 rounded-lg bg-sky-500/12 hover:bg-sky-500/20 border border-sky-500/35 text-sky-500 font-medium text-[11px] flex items-center gap-1.5 disabled:opacity-50"
                    >
                      {tursoUploadProgress ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      ) : activeEpisode.cloudAudioSynced ? (
                        <Check className="w-3.5 h-3.5 text-emerald-500" aria-hidden="true" />
                      ) : (
                        <CloudUpload className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      <span>
                        {tursoUploadProgress
                          ? `Uploading ${tursoUploadProgress.percent}%`
                          : activeEpisode.cloudAudioSynced
                            ? 'Uploaded to Turso'
                            : 'Upload to Turso'}
                      </span>
                    </button>

                    {/* Pull Encrypted .wav from Turso on another Lunaris/Solis device */}
                    {!audioUrl && activeEpisode.cloudAudioSynced && (
                      <button
                        type="button"
                        disabled={pullingAudioId === activeEpisode.id}
                        onClick={() => void handlePullEpisodeAudio(activeEpisode)}
                        title="Download and decrypt the rendered .wav audio from your Turso DB into local storage"
                        className="px-2.5 py-1.5 rounded-lg bg-emerald-500/12 hover:bg-emerald-500/20 border border-emerald-500/35 text-emerald-500 font-medium text-[11px] flex items-center gap-1.5 disabled:opacity-50"
                      >
                        {pullingAudioId === activeEpisode.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <CloudDownload className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        <span>
                          {pullingAudioId === activeEpisode.id
                            ? `Pulling ${pullAudioPercent}%`
                            : 'Pull Audio from Turso'}
                        </span>
                      </button>
                    )}

                    {audioUrl && (
                      <button
                        type="button"
                        onClick={handleDownloadWav}
                        className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-primary)] hover:bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] text-[11px] flex items-center gap-1"
                      >
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>.wav</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={handleDownloadMarkdown}
                      className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-primary)] hover:bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] text-[11px] flex items-center gap-1"
                    >
                      <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>.md</span>
                    </button>
                  </div>
                </div>

                {/* Live Turso Upload Progress Bar */}
                {tursoUploadProgress && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-sky-200">
                      <span>{tursoUploadProgress.message}</span>
                      <span className="font-mono">{tursoUploadProgress.percent}%</span>
                    </div>
                    <progress
                      value={tursoUploadProgress.percent}
                      max={100}
                      className="w-full h-1.5 rounded-full overflow-clip accent-sky-400"
                    />
                  </div>
                )}

                {/* Live TTS Rendering Progress Bar */}
                {renderProgress && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                      <span>{renderProgress.statusMessage}</span>
                      <span className="font-mono">
                        {renderProgress.completedTurns}/{renderProgress.totalTurns}
                      </span>
                    </div>
                    <progress
                      value={renderProgress.completedTurns}
                      max={Math.max(1, renderProgress.totalTurns)}
                      className="w-full h-2 rounded-full overflow-clip accent-[var(--accent)]"
                    />
                  </div>
                )}

                {/* Playback Transport Controls */}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {!audioUrl && geminiApiKey?.trim() && !renderProgress && (
                    <button
                      type="button"
                      onClick={() => void handleRenderAudio(activeEpisode)}
                      className="px-3.5 py-2 rounded-xl bg-[var(--accent)] hover:opacity-90 text-white font-semibold flex items-center gap-1.5"
                    >
                      <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>
                        Render Real Studio Voices ({activeEpisode.hostAName}·{activeEpisode.hostAVoice}
                        {FORMAT_META[activeEpisode.format].twoHost
                          ? ` & ${activeEpisode.hostBName}·${activeEpisode.hostBVoice}`
                          : ''}
                        )
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => handleSkip(-15)}
                    aria-label="Back 15 seconds"
                    className="p-2 rounded-lg bg-[var(--bg-primary)] hover:bg-[var(--bg-tertiary)] border border-[var(--border-subtle)]"
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={togglePlay}
                    data-testid="podcast-play-btn"
                    className={
                      audioUrl || !geminiApiKey?.trim()
                        ? 'px-3.5 py-2 rounded-xl bg-[var(--accent)] text-white font-semibold flex items-center gap-1.5'
                        : 'px-3 py-2 rounded-xl bg-[var(--bg-primary)] hover:bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] text-[var(--text-muted)] font-medium flex items-center gap-1.5'
                    }
                  >
                    {isPlaying ? (
                      <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                    ) : (
                      <Play className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>
                      {isPlaying
                        ? 'Pause'
                        : audioUrl
                        ? 'Play Studio Episode'
                        : 'Browser TTS Preview'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSkip(15)}
                    aria-label="Forward 15 seconds"
                    className="p-2 rounded-lg bg-[var(--bg-primary)] hover:bg-[var(--bg-tertiary)] border border-[var(--border-subtle)]"
                  >
                    <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>

                  {audioUrl && (
                    <div className="flex-1 min-w-[140px] flex items-center gap-2">
                      <span className="font-mono text-[10px] text-[var(--text-muted)]">
                        {formatSec(currentTime)}
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={Math.max(1, duration)}
                        step={0.1}
                        value={Math.min(currentTime, duration || 0)}
                        onChange={(e) => {
                          const t = Number(e.target.value);
                          setCurrentTime(t);
                          if (audioRef.current) audioRef.current.currentTime = t;
                        }}
                        aria-label="Seek episode timeline"
                        className="flex-1 accent-[var(--accent)]"
                      />
                      <span className="font-mono text-[10px] text-[var(--text-muted)]">
                        {formatSec(duration)}
                      </span>
                    </div>
                  )}

                  {/* Speed Picker */}
                  <select
                    value={speed}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      setSpeed(next);
                      if (audioRef.current) audioRef.current.playbackRate = next;
                      webSpeechRef.current?.setRate(next);
                    }}
                    aria-label="Playback speed"
                    className="px-2 py-1.5 rounded-lg bg-[var(--bg-primary)] border border-[var(--border-subtle)] text-[11px] font-mono"
                  >
                    {SPEED_OPTIONS.map((s) => (
                      <option key={s} value={s}>
                        {s}×
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Show Notes & Selectable Follow-Up Angles */}
              <div className="rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-subtle)] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-[11px] uppercase tracking-wider text-[var(--text-faint)]">
                    Show Notes &amp; Insights
                  </div>
                  {activeEpisode.showNotes.groundingLabel && (
                    <span className="px-2 py-0.5 rounded-full bg-[var(--bg-primary)] border border-[var(--border-subtle)] text-[10px] text-[var(--text-muted)]">
                      {activeEpisode.showNotes.groundingLabel}
                    </span>
                  )}
                </div>

                <div className="p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-subtle)]">
                  <div className="text-[10px] font-mono uppercase text-[var(--accent)] mb-1">Core Thesis</div>
                  <p className="text-xs font-medium leading-relaxed text-[var(--text-normal)]">
                    {activeEpisode.showNotes.coreThesis}
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-mono uppercase text-[var(--text-faint)]">Key Insights</div>
                    <ul className="space-y-1 text-[11px] text-[var(--text-muted)] list-disc pl-4">
                      {activeEpisode.showNotes.keyInsights.map((ins, i) => (
                        <li key={i}>{ins}</li>
                      ))}
                    </ul>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[10px] font-mono uppercase text-[var(--text-faint)]">Blind Spots &amp; Tensions</div>
                    <ul className="space-y-1 text-[11px] text-[var(--text-muted)] list-disc pl-4">
                      {activeEpisode.showNotes.blindSpots.map((b, i) => (
                        <li key={i}>{b}</li>
                      ))}
                    </ul>
                  </div>
                </div>

                {activeEpisode.showNotes.externalSources &&
                  activeEpisode.showNotes.externalSources.length > 0 && (
                    <div className="pt-2 border-t border-[var(--border-subtle)] space-y-1.5">
                      <div className="text-[10px] font-mono uppercase text-[var(--text-faint)] flex items-center gap-1">
                        <Globe className="w-3 h-3" aria-hidden="true" />
                        <span>Sources &amp; Research</span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {activeEpisode.showNotes.externalSources.map((src, idx) => (
                          <a
                            key={`${src.url}-${idx}`}
                            href={src.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--bg-primary)] hover:bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] text-[11px] text-[var(--accent)]"
                          >
                            <span className="truncate max-w-[200px]">{src.title}</span>
                            <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                          </a>
                        ))}
                      </div>
                    </div>
                  )}

                {/* User-Selectable Follow-Up Angle */}
                {activeEpisode.showNotes.followUpPrompts.length > 0 && (
                  <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
                    <div className="text-[10px] font-mono uppercase text-[var(--text-faint)]">
                      Pick a Follow-Up Angle
                    </div>
                    <div className="space-y-1.5">
                      {activeEpisode.showNotes.followUpPrompts.map((promptText, idx) => (
                        <label
                          key={idx}
                          className={`flex items-start gap-2 p-2 rounded-xl border cursor-pointer text-[11px] ${
                            selectedPromptIdx === idx
                              ? 'bg-[var(--accent)]/12 border-[var(--accent)]/50 text-[var(--text-normal)]'
                              : 'bg-[var(--bg-primary)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                          }`}
                        >
                          <input
                            type="radio"
                            name="followup-angle"
                            checked={selectedPromptIdx === idx}
                            onChange={() => setSelectedPromptIdx(idx)}
                            className="mt-0.5"
                          />
                          <span>{promptText}</span>
                        </label>
                      ))}
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {isSolis && onStartFollowUpDraft && (
                        <button
                          type="button"
                          data-testid="start-followup-draft-btn"
                          onClick={() => {
                            const chosen =
                              activeEpisode.showNotes.followUpPrompts[selectedPromptIdx] ||
                              activeEpisode.showNotes.followUpPrompts[0];
                            onStartFollowUpDraft(`Follow-Up: ${activeEpisode.title}`, chosen);
                          }}
                          className="px-3 py-1.5 rounded-xl bg-[var(--accent)] hover:opacity-90 text-white font-semibold text-[11px] flex items-center gap-1.5"
                        >
                          <Feather className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Start Follow-Up Draft</span>
                        </button>
                      )}
                      {!isSolis && onReflectInSolis && (
                        <button
                          type="button"
                          data-testid="briefing-reflect-solis-btn"
                          onClick={() => {
                            const chosen =
                              activeEpisode.showNotes.followUpPrompts[selectedPromptIdx] ||
                              activeEpisode.showNotes.coreThesis;
                            onReflectInSolis({
                              bookTitle: activeEpisode.sourceTitles[0] || activeEpisode.title,
                              quoteText: `${activeEpisode.showNotes.coreThesis}\n\nFollow-up prompt: ${chosen}`,
                              source: 'wisdom',
                            });
                          }}
                          className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-semibold text-[11px] flex items-center gap-1.5"
                        >
                          <Feather className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Reflect in Solis</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Synced & Editable Transcript */}
              <div className="rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-subtle)] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="font-semibold text-[11px] uppercase tracking-wider text-[var(--text-faint)]">
                    Synced Script &amp; Transcript (Click any turn to jump · Edit before rendering)
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleAddTurn()}
                    className="px-2 py-1 rounded-lg bg-[var(--bg-primary)] hover:bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] text-[11px] flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3" aria-hidden="true" />
                    <span>Add Turn</span>
                  </button>
                </div>

                <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
                  {activeEpisode.turns.map((turn, idx) => {
                    const isActive = idx === displayTurnIdx;
                    const isEditing = editingTurnId === turn.id;
                    return (
                      <div
                        key={turn.id}
                        onClick={() => {
                          if (isEditing) return;
                          setActiveTurnIdx(idx);
                          if (playbackMode === 'wav' && audioRef.current && typeof turn.startTime === 'number') {
                            audioRef.current.currentTime = turn.startTime;
                            setCurrentTime(turn.startTime);
                          } else if (isPlaying) {
                            webSpeechRef.current?.playFrom(idx);
                          }
                        }}
                        className={`p-3 rounded-xl border transition-colors cursor-pointer space-y-1.5 ${
                          isActive
                            ? 'bg-[var(--accent)]/12 border-[var(--accent)]/60'
                            : 'bg-[var(--bg-primary)] border-[var(--border-subtle)] hover:border-[var(--accent)]/35'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                                turn.speaker === 'hostB'
                                  ? 'bg-amber-500/20 text-amber-300'
                                  : 'bg-purple-500/20 text-purple-300'
                              }`}
                            >
                              {turn.speakerName}
                            </span>
                            {typeof turn.startTime === 'number' && (
                              <span className="text-[10px] font-mono text-[var(--text-faint)]">
                                {formatSec(turn.startTime)}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                            {FORMAT_META[activeEpisode.format].twoHost && (
                              <button
                                type="button"
                                onClick={() =>
                                  void handleUpdateTurn(turn.id, {
                                    speaker: turn.speaker === 'hostA' ? 'hostB' : 'hostA',
                                  })
                                }
                                title="Swap speaker"
                                className="px-1.5 py-0.5 rounded text-[10px] text-[var(--text-faint)] hover:text-[var(--text-normal)] hover:bg-[var(--bg-tertiary)]"
                              >
                                Swap
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setEditingTurnId(isEditing ? null : turn.id)}
                              aria-label={isEditing ? 'Finish editing turn' : 'Edit turn'}
                              className="p-1 rounded text-[var(--text-faint)] hover:text-[var(--text-normal)]"
                            >
                              {isEditing ? <Check className="w-3 h-3 text-emerald-400" /> : <Edit3 className="w-3 h-3" />}
                            </button>
                            {activeEpisode.turns.length > 1 && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteTurn(turn.id)}
                                aria-label="Delete turn"
                                className="p-1 rounded text-[var(--text-faint)] hover:text-rose-400"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        </div>

                        {isEditing ? (
                          <textarea
                            value={turn.text}
                            onChange={(e) => void handleUpdateTurn(turn.id, { text: e.target.value })}
                            rows={3}
                            onClick={(e) => e.stopPropagation()}
                            className="w-full p-2 rounded-lg bg-[var(--bg-secondary)] border border-[var(--accent)] text-xs text-[var(--text-normal)] outline-none"
                          />
                        ) : (
                          <p className="text-xs leading-relaxed text-[var(--text-normal)]">
                            {stripInlineVocalTags(turn.text)}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          ) : (
            <div className="rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-subtle)] p-8 text-center text-[var(--text-muted)] space-y-2">
              <Headphones className="w-8 h-8 mx-auto opacity-40" aria-hidden="true" />
              <p className="font-semibold text-sm text-[var(--text-normal)]">
                Select an episode or generate one above
              </p>
              <p className="text-xs text-[var(--text-faint)] max-w-md mx-auto">
                Your script, insights, blind spots, and synced transcript will appear here—editable before rendering to .wav.
              </p>
            </div>
          )}
        </div>
      </div>
      </div>
    </div>
  );
};
