'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CloudUpload,
  HardDrive,
  Loader2,
  Lock,
  MessageSquare,
  Mic,
  MicOff,
  PhoneOff,
  Plus,
  Send,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { BookHighlight } from '@/types/book';
import {
  TalkItOutGateState,
  TalkItOutGoldenLine,
  TalkItOutSession,
  TalkItOutTurn,
  WritingEntry,
} from '@/types/writing';
import {
  ActiveLiveInterviewerController,
  INTERVIEWER_VOICES,
  TalkItOutContextPacket,
  sendQuietTextInterviewerTurn,
  startLiveInterviewerSession,
  synthesizeTalkItOutOffRamp,
} from '@/lib/audio/liveInterviewer';
import {
  deleteTalkItOutSession,
  getTalkItOutSessions,
  saveTalkItOutSession,
} from '@/lib/storage/idb';
import { uploadTalkItOutSessionToTurso } from '@/lib/audio/podcastTursoSync';
import {
  countDraftWords,
  evaluateTalkItOutGate,
  lockGateAfterSprint,
} from '@/lib/writing/talkItOutGate';
import { ExternalArticleContext } from '@/lib/audio/bookContextExtractor';

const SOFT_WRAP_SEC = 4 * 60; // 4-minute Spark Sprint wrap-up
const EXTEND_STEP_SEC = 3 * 60; // +3 min extend
const HARD_CAP_SEC = 10 * 60; // strict 10-minute billing safety cap

export interface TalkItOutPanelProps {
  draftId?: string;
  draftTitle: string;
  draftText: string;
  writingEntries?: WritingEntry[];
  highlights?: BookHighlight[];
  savedResearch?: ExternalArticleContext[];
  geminiApiKey?: string;
  gateState: TalkItOutGateState;
  onGateChange: (next: TalkItOutGateState) => void;
  /** Inserts text into the active Solis draft without crediting auto-inserted words toward the +75-word unlock */
  onInsertIntoDraft: (text: string) => void;
  onClose?: () => void;
  compact?: boolean;
}

function formatClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatCooldown(ms: number): string {
  const mins = Math.max(1, Math.ceil(ms / 60_000));
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const rem = mins % 60;
    return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
  }
  return `${mins}m`;
}

export const TalkItOutPanel: React.FC<TalkItOutPanelProps> = ({
  draftId,
  draftTitle,
  draftText,
  writingEntries = [],
  highlights = [],
  savedResearch = [],
  geminiApiKey,
  gateState,
  onGateChange,
  onInsertIntoDraft,
  onClose,
  compact = false,
}) => {
  const [selectedPresetId, setSelectedPresetId] = useState<string>(INTERVIEWER_VOICES[0].id);
  const [inputMode, setInputMode] = useState<'voice' | 'text'>('voice');
  const [selectedExtraNoteIds, setSelectedExtraNoteIds] = useState<string[]>([]);
  const [selectedHighlightIds, setSelectedHighlightIds] = useState<string[]>([]);
  const [includeSavedResearch, setIncludeSavedResearch] = useState<boolean>(savedResearch.length > 0);

  // Active session state
  const [sessionPhase, setSessionPhase] = useState<'idle' | 'connecting' | 'live' | 'synthesizing' | 'offramp'>('idle');
  const [statusDetail, setStatusDetail] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [muted, setMuted] = useState<boolean>(false);
  const [hostSpeaking, setHostSpeaking] = useState<boolean>(false);
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [softCapSec, setSoftCapSec] = useState<number>(SOFT_WRAP_SEC);
  const [wrapUpSent, setWrapUpSent] = useState<boolean>(false);

  const [turns, setTurns] = useState<TalkItOutTurn[]>([]);
  const [liveUserDraft, setLiveUserDraft] = useState<string>('');
  const [liveHostDraft, setLiveHostDraft] = useState<string>('');
  const [goldenLines, setGoldenLines] = useState<TalkItOutGoldenLine[]>([]);
  const [textInput, setTextInput] = useState<string>('');
  const [isSendingText, setIsSendingText] = useState<boolean>(false);

  // Saved sessions + Turso upload state
  const [activeCompletedSession, setActiveCompletedSession] = useState<TalkItOutSession | null>(null);
  const [savedSessions, setSavedSessions] = useState<TalkItOutSession[]>([]);
  const [uploadingSessionId, setUploadingSessionId] = useState<string | null>(null);
  const [tursoMessage, setTursoMessage] = useState<string | null>(null);
  const [insertedOffRamp, setInsertedOffRamp] = useState<boolean>(false);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());

  const controllerRef = useRef<ActiveLiveInterviewerController | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const turnsRef = useRef<TalkItOutTurn[]>([]);
  const goldenLinesRef = useRef<TalkItOutGoldenLine[]>([]);
  const elapsedRef = useRef<number>(0);
  const sessionMetaRef = useRef<{
    mode: TalkItOutSession['mode'];
    modelUsed?: string;
    startedAt: number;
  }>({ mode: 'text-fallback', startedAt: 0 });

  useEffect(() => {
    turnsRef.current = turns;
  }, [turns]);
  useEffect(() => {
    goldenLinesRef.current = goldenLines;
  }, [goldenLines]);
  useEffect(() => {
    elapsedRef.current = elapsedSec;
  }, [elapsedSec]);

  // Load saved Talk It Out sessions from local IndexedDB / localStorage on mount
  useEffect(() => {
    let active = true;
    void getTalkItOutSessions().then((list) => {
      if (active) setSavedSessions(list);
    });
    return () => {
      active = false;
    };
  }, []);

  // Periodic tick to keep cooldown timer fresh when locked
  useEffect(() => {
    if (!gateState.locked) return;
    const iv = setInterval(() => setNowTick(Date.now()), 30_000);
    return () => clearInterval(iv);
  }, [gateState.locked]);

  // Cleanup any active voice connection if component unmounts
  useEffect(() => {
    return () => {
      void controllerRef.current?.endSession().catch(() => {});
      controllerRef.current = null;
    };
  }, []);

  const selectedVoice = useMemo(
    () => INTERVIEWER_VOICES.find((v) => v.id === selectedPresetId) || INTERVIEWER_VOICES[0],
    [selectedPresetId]
  );

  const gateEval = useMemo(() => evaluateTalkItOutGate(gateState, nowTick), [gateState, nowTick]);
  const draftWords = useMemo(() => countDraftWords(draftText), [draftText]);

  const buildContextPacket = (): TalkItOutContextPacket => ({
    draftTitle: draftTitle || 'Untitled Reflection',
    draftText,
    extraNotes: writingEntries
      .filter((e) => selectedExtraNoteIds.includes(e.id))
      .slice(0, 3)
      .map((e) => ({ title: e.title || 'Untitled Note', content: e.content || '' })),
    highlights: highlights
      .filter((h) => selectedHighlightIds.includes(h.id))
      .slice(0, 4)
      .map((h) => ({ text: h.text, note: h.note })),
    researchBriefs: includeSavedResearch
      ? savedResearch.slice(0, 2).map((r) => ({ title: r.title, text: r.text }))
      : [],
  });

  const finalizeAndBuildOffRamp = async () => {
    const ctrl = controllerRef.current;
    controllerRef.current = null;
    if (ctrl) {
      await ctrl.endSession().catch(() => {});
    }
    setHostSpeaking(false);
    setMuted(false);

    const finalTurns = turnsRef.current;
    const finalGoldenLines = goldenLinesRef.current;

    if (finalTurns.length === 0) {
      setSessionPhase('idle');
      setStatusDetail('');
      return;
    }

    setSessionPhase('synthesizing');
    setStatusDetail('Distilling your Golden Lines & Writing Off-Ramp…');

    try {
      const offRamp = await synthesizeTalkItOutOffRamp({
        apiKey: geminiApiKey,
        draftTitle,
        draftText,
        turns: finalTurns,
        goldenLines: finalGoldenLines,
      });

      const now = Date.now();
      const completed: TalkItOutSession = {
        id: `talk-${now}-${Math.random().toString(36).slice(2, 6)}`,
        appOrigin: 'solis',
        draftId,
        draftTitle: draftTitle || 'Untitled Reflection',
        hostName: selectedVoice.hostName,
        hostVoice: selectedVoice.voice,
        mode: sessionMetaRef.current.mode,
        modelUsed: sessionMetaRef.current.modelUsed,
        durationSec: Math.max(1, elapsedRef.current),
        turns: finalTurns,
        goldenLines: finalGoldenLines,
        offRamp,
        createdAt: sessionMetaRef.current.startedAt || now,
        updatedAt: now,
      };

      const updatedList = await saveTalkItOutSession(completed);
      setSavedSessions(updatedList);
      setActiveCompletedSession(completed);
      setInsertedOffRamp(false);
      setSessionPhase('offramp');
      setStatusDetail('Saved locally to this device.');

      // Engage Write-to-Unlock (+75 newly typed words) so speaking feeds writing!
      const nextGate = lockGateAfterSprint(countDraftWords(draftText), draftId);
      onGateChange(nextGate);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not build Off-Ramp summary.');
      setSessionPhase('idle');
    }
  };

  // Guided 4-Minute Sprint timer + 10-Minute Hard Safety Cap
  useEffect(() => {
    if (sessionPhase !== 'live') return;
    const iv = setInterval(() => {
      setElapsedSec((prev) => {
        const next = prev + 1;
        if (next === softCapSec && !wrapUpSent) {
          setWrapUpSent(true);
          if (controllerRef.current) {
            void controllerRef.current.sendWrapUpNudge();
          } else {
            setStatusDetail('4-minute mark — wrap up and take this thread to your draft!');
          }
        }
        if (next >= HARD_CAP_SEC) {
          void finalizeAndBuildOffRamp();
        }
        return next;
      });
    }, 1000);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionPhase, softCapSec, wrapUpSent]);

  const handleStartSession = async () => {
    if (gateEval.isLocked) return;
    if (!geminiApiKey?.trim()) {
      setErrorMessage('Add your BYOK Gemini API key in Settings to start a Talk It Out session.');
      return;
    }

    setErrorMessage(null);
    setTursoMessage(null);
    setTurns([]);
    turnsRef.current = [];
    setGoldenLines([]);
    goldenLinesRef.current = [];
    setLiveUserDraft('');
    setLiveHostDraft('');
    setActiveCompletedSession(null);
    setElapsedSec(0);
    setSoftCapSec(SOFT_WRAP_SEC);
    setWrapUpSent(false);
    setSessionPhase('connecting');

    const ctx = buildContextPacket();

    if (inputMode === 'text') {
      sessionMetaRef.current = {
        mode: 'text-fallback',
        modelUsed: 'gemini-3.8-flash',
        startedAt: Date.now(),
      };
      setStatusDetail(`Opening Quiet Text Interview with ${selectedVoice.hostName}…`);
      try {
        const first = await sendQuietTextInterviewerTurn({
          apiKey: geminiApiKey,
          hostName: selectedVoice.hostName,
          context: ctx,
          history: [],
        });
        const firstTurn: TalkItOutTurn = {
          id: `t-${Date.now()}`,
          role: 'interviewer',
          text: first.reply,
          timestamp: Date.now(),
        };
        setTurns([firstTurn]);
        if (first.goldenLine) setGoldenLines([first.goldenLine]);
        setSessionPhase('live');
        setStatusDetail(`Quiet Text Interview · ${selectedVoice.hostName}`);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Could not start Quiet Interviewer.');
        setSessionPhase('idle');
      }
      return;
    }

    // Real-time Gemini Live Voice (WebRTC Paid -> WebSocket Free-Tier auto-fallback)
    try {
      if (!remoteAudioRef.current) {
        throw new Error('Audio element not ready yet.');
      }
      const ctrl = await startLiveInterviewerSession({
        apiKey: geminiApiKey,
        hostName: selectedVoice.hostName,
        voice: selectedVoice.voice,
        context: ctx,
        audioElement: remoteAudioRef.current,
        callbacks: {
          onStatusChange: (status, detail) => {
            if (detail) setStatusDetail(detail);
            if (status === 'connected') {
              setSessionPhase('live');
            } else if (status === 'error') {
              setSessionPhase('idle');
            }
          },
          onUserTranscript: (text, isFinal) => {
            if (!isFinal) {
              setLiveUserDraft(text);
            } else if (text.trim()) {
              setLiveUserDraft('');
              setTurns((prev) => [
                ...prev,
                { id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, role: 'user', text: text.trim(), timestamp: Date.now() },
              ]);
            }
          },
          onInterviewerTranscript: (text, isFinal) => {
            if (!isFinal) {
              setLiveHostDraft(text);
            } else if (text.trim()) {
              setLiveHostDraft('');
              setTurns((prev) => [
                ...prev,
                { id: `h-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, role: 'interviewer', text: text.trim(), timestamp: Date.now() },
              ]);
            }
          },
          onGoldenLinePinned: (line) => {
            setGoldenLines((prev) => {
              if (prev.some((g) => g.quote.toLowerCase() === line.quote.toLowerCase())) return prev;
              return [...prev, line];
            });
          },
          onSpeakingStateChange: (speaking) => setHostSpeaking(speaking),
          onError: (msg) => setErrorMessage(msg),
        },
      });
      controllerRef.current = ctrl;
      sessionMetaRef.current = {
        mode: ctrl.mode,
        modelUsed: ctrl.model,
        startedAt: Date.now(),
      };
      setSessionPhase('live');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not open real-time voice line.';
      setErrorMessage(`${msg} — You can switch to Quiet Text mode right above.`);
      setSessionPhase('idle');
      setStatusDetail('');
    }
  };

  const handleSendTextReply = async () => {
    const clean = textInput.trim();
    if (!clean || isSendingText || !geminiApiKey?.trim()) return;
    setIsSendingText(true);
    setErrorMessage(null);
    const userTurn: TalkItOutTurn = {
      id: `u-${Date.now()}`,
      role: 'user',
      text: clean,
      timestamp: Date.now(),
    };
    const nextHistory = [...turns, userTurn];
    setTurns(nextHistory);
    setTextInput('');

    try {
      const res = await sendQuietTextInterviewerTurn({
        apiKey: geminiApiKey,
        hostName: selectedVoice.hostName,
        context: buildContextPacket(),
        history: nextHistory,
        userMessage: clean,
        wrapUp: elapsedSec >= softCapSec,
      });
      setTurns((prev) => [
        ...prev,
        { id: `h-${Date.now()}`, role: 'interviewer', text: res.reply, timestamp: Date.now() },
      ]);
      if (res.goldenLine) {
        setGoldenLines((prev) => [...prev, res.goldenLine!]);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not send reply.');
    } finally {
      setIsSendingText(false);
    }
  };

  const handleExtendSprint = () => {
    const nextSoft = Math.min(HARD_CAP_SEC - 30, softCapSec + EXTEND_STEP_SEC);
    setSoftCapSec(nextSoft);
    setWrapUpSent(false);
    setStatusDetail(`Extended sprint (+3 min · hard cap ${formatClock(HARD_CAP_SEC)}).`);
  };

  const handleToggleMute = () => {
    const next = !muted;
    setMuted(next);
    controllerRef.current?.setMuted(next);
  };

  const handleInsertGoldenLine = async (line: TalkItOutGoldenLine) => {
    onInsertIntoDraft(`\n> "${line.quote}"\n`);
    setGoldenLines((prev) => prev.map((g) => (g.id === line.id ? { ...g, inserted: true } : g)));
    if (activeCompletedSession) {
      const nextSession: TalkItOutSession = {
        ...activeCompletedSession,
        goldenLines: activeCompletedSession.goldenLines.map((g) =>
          g.id === line.id ? { ...g, inserted: true } : g
        ),
      };
      const updated = await saveTalkItOutSession(nextSession);
      const savedCopy = updated.find((s) => s.id === nextSession.id) || nextSession;
      setActiveCompletedSession(savedCopy);
      setSavedSessions(updated);
    }
  };

  const handleInsertFullOffRamp = (session: TalkItOutSession) => {
    const parts: string[] = [];
    if (session.offRamp?.openingParagraph) {
      parts.push(session.offRamp.openingParagraph);
    }
    if (session.goldenLines.length > 0) {
      parts.push(
        `### Golden Lines (${session.hostName} Interview)\n` +
          session.goldenLines.map((g) => `- "${g.quote}"`).join('\n')
      );
    }
    if (session.offRamp?.followUpPrompts?.length) {
      parts.push(
        `### Next Questions to Explore\n` +
          session.offRamp.followUpPrompts.map((p) => `- ${p}`).join('\n')
      );
    }
    if (parts.length > 0) {
      onInsertIntoDraft(`\n\n${parts.join('\n\n')}\n`);
      setInsertedOffRamp(true);
    }
  };

  const handleUploadToTurso = async (session: TalkItOutSession) => {
    setUploadingSessionId(session.id);
    setTursoMessage(null);
    setErrorMessage(null);
    try {
      const synced = await uploadTalkItOutSessionToTurso(session);
      setSavedSessions((prev) => [synced, ...prev.filter((s) => s.id !== synced.id)]);
      if (activeCompletedSession?.id === synced.id) {
        setActiveCompletedSession(synced);
      }
      setTursoMessage(`Uploaded "${synced.draftTitle}" session & Golden Lines to your E2EE Turso vault.`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Upload to Turso failed.');
    } finally {
      setUploadingSessionId(null);
    }
  };

  const handleDeleteSavedSession = async (sessionId: string) => {
    const next = await deleteTalkItOutSession(sessionId);
    setSavedSessions(next);
    if (activeCompletedSession?.id === sessionId) {
      setActiveCompletedSession(null);
      setSessionPhase('idle');
    }
  };

  return (
    <div
      data-testid="talk-it-out-panel"
      className={`flex flex-col bg-[var(--bg-secondary)] border border-[var(--border-subtle)] rounded-2xl overflow-hidden ${
        compact ? 'h-full' : ''
      }`}
    >
      {/* Hidden WebRTC remote audio output */}
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

      {/* Header */}
      <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 bg-[var(--bg-primary)]/60">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[var(--accent)] shrink-0" aria-hidden="true" />
            <h3 className="text-xs font-bold text-[var(--text-normal)] truncate">
              Talk It Out — Live Curious Interviewer
            </h3>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-[var(--text-faint)]">
              Text-only local save
            </span>
          </div>
          <p className="text-[11px] text-[var(--text-muted)] truncate mt-0.5">
            1-on-1 literary interview on &ldquo;{draftTitle || 'Untitled Draft'}&rdquo; ({draftWords}w) · pins your sharpest spoken phrases
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Talk It Out"
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-normal)] hover:bg-[var(--bg-tertiary)]"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Main Body */}
      <div className="p-4 space-y-3 overflow-y-auto flex-1">
        {/* Error / Turso banners */}
        {errorMessage && (
          <div className="p-2.5 rounded-xl bg-rose-950/35 border border-rose-700/45 text-[11px] text-rose-200">
            {errorMessage}
          </div>
        )}
        {tursoMessage && (
          <div className="p-2.5 rounded-xl bg-emerald-950/35 border border-emerald-700/45 text-[11px] text-emerald-200 flex items-center gap-1.5">
            <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{tursoMessage}</span>
          </div>
        )}

        {/* Write-to-Unlock (+75 Newly Typed Words) Gate Card */}
        {gateEval.isLocked && sessionPhase !== 'live' && sessionPhase !== 'connecting' && (
          <div
            data-testid="talk-it-out-locked-gate"
            className="p-3.5 rounded-xl bg-amber-950/25 border border-amber-700/45 space-y-2"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-200">
                <Lock className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                <span>Write {gateEval.wordsRemaining} more words to unlock your next voice sprint</span>
              </div>
              <span className="text-[10px] font-mono text-amber-300">
                {gateEval.state.earnedWords}/{gateEval.state.requiredWords}w
              </span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-[var(--bg-primary)] overflow-hidden">
              <div
                className="h-full bg-amber-400 transition-all"
                style={{ width: `${Math.max(4, gateEval.progressPct)}%` }}
              />
            </div>
            <p className="text-[11px] text-amber-200/80">
              Solis protects your writing rhythm: type {gateEval.wordsRemaining} fresh words in your draft (auto-inserted text doesn&apos;t count), or wait {formatCooldown(gateEval.cooldownRemainingMs)} / next morning for an automatic reset.
            </p>
          </div>
        )}

        {/* IDLE / PRE-CALL SETUP */}
        {sessionPhase === 'idle' && !gateEval.isLocked && (
          <div className="space-y-3">
            {/* Voice & Mode Picker */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label className="space-y-1 text-[11px]">
                <span className="text-[var(--text-faint)] font-medium block">Interviewer Voice</span>
                <select
                  value={selectedPresetId}
                  onChange={(e) => setSelectedPresetId(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-subtle)] text-xs text-[var(--text-normal)]"
                >
                  {INTERVIEWER_VOICES.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.hostName} · {v.voice} ({v.gender === 'female' ? '♀' : '♂'}) — {v.vibe}
                    </option>
                  ))}
                </select>
              </label>

              <div className="space-y-1 text-[11px]">
                <span className="text-[var(--text-faint)] font-medium block">Mode</span>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setInputMode('voice')}
                    className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors ${
                      inputMode === 'voice'
                        ? 'bg-[var(--accent)]/15 border-[var(--accent)] text-[var(--accent)]'
                        : 'bg-[var(--bg-primary)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                    }`}
                  >
                    <Mic className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Live Voice</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setInputMode('text')}
                    className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors ${
                      inputMode === 'text'
                        ? 'bg-[var(--accent)]/15 border-[var(--accent)] text-[var(--accent)]'
                        : 'bg-[var(--bg-primary)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                    }`}
                  >
                    <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Quiet Text</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Strict Opt-In Context Picker */}
            <div className="p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-subtle)] space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold text-[var(--text-normal)]">
                  Opt-In Context (Never reads your whole vault)
                </span>
                <span className="text-[10px] text-[var(--text-faint)]">Active draft included</span>
              </div>

              {writingEntries.length > 0 && (
                <div className="space-y-1">
                  <span className="text-[10px] text-[var(--text-faint)]">Optional Archive Notes (up to 3):</span>
                  <div className="flex flex-wrap gap-1.5">
                    {writingEntries.slice(0, 5).map((entry) => {
                      const active = selectedExtraNoteIds.includes(entry.id);
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          onClick={() =>
                            setSelectedExtraNoteIds((prev) =>
                              prev.includes(entry.id)
                                ? prev.filter((id) => id !== entry.id)
                                : [...prev, entry.id].slice(0, 3)
                            )
                          }
                          className={`px-2 py-0.5 rounded-full border text-[10px] truncate max-w-[170px] ${
                            active
                              ? 'bg-[var(--accent)]/15 border-[var(--accent)] text-[var(--accent)]'
                              : 'bg-[var(--bg-secondary)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                          }`}
                        >
                          {entry.title || 'Untitled Note'}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {highlights.length > 0 && (
                <div className="space-y-1">
                  <span className="text-[10px] text-[var(--text-faint)]">Optional Recent Lunaris Highlights (up to 4):</span>
                  <div className="flex flex-wrap gap-1.5">
                    {highlights.slice(0, 5).map((h) => {
                      const active = selectedHighlightIds.includes(h.id);
                      return (
                        <button
                          key={h.id}
                          type="button"
                          onClick={() =>
                            setSelectedHighlightIds((prev) =>
                              prev.includes(h.id)
                                ? prev.filter((id) => id !== h.id)
                                : [...prev, h.id].slice(0, 4)
                            )
                          }
                          className={`px-2 py-0.5 rounded-full border text-[10px] truncate max-w-[200px] ${
                            active
                              ? 'bg-[var(--accent)]/15 border-[var(--accent)] text-[var(--accent)]'
                              : 'bg-[var(--bg-secondary)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                          }`}
                        >
                          &ldquo;{h.text.slice(0, 42)}…&rdquo;
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {savedResearch.length > 0 && (
                <label className="flex items-center gap-2 text-[11px] text-[var(--text-muted)] cursor-pointer pt-0.5">
                  <input
                    type="checkbox"
                    checked={includeSavedResearch}
                    onChange={(e) => setIncludeSavedResearch(e.target.checked)}
                  />
                  <span>Include {savedResearch.length} saved Stage-1 research dossier{savedResearch.length === 1 ? '' : 's'}</span>
                </label>
              )}
            </div>

            <button
              type="button"
              data-testid="start-talk-it-out-btn"
              onClick={() => void handleStartSession()}
              className="w-full py-2.5 px-4 rounded-xl bg-[var(--accent)] hover:opacity-90 text-white text-xs font-semibold flex items-center justify-center gap-2"
            >
              {inputMode === 'voice' ? (
                <Mic className="w-4 h-4" aria-hidden="true" />
              ) : (
                <MessageSquare className="w-4 h-4" aria-hidden="true" />
              )}
              <span>
                Start 4-Minute {inputMode === 'voice' ? 'Live Voice' : 'Quiet Text'} Sprint with {selectedVoice.hostName}
              </span>
            </button>
            <p className="text-[10px] text-[var(--text-faint)] text-center">
              Auto-detects Paid Gemini Live WebRTC or Free-Tier Gemini 4 Live WebSocket · Zero audio stored · Write +75 words afterwards to unlock next sprint.
            </p>
          </div>
        )}

        {/* CONNECTING / SYNTHESIZING */}
        {(sessionPhase === 'connecting' || sessionPhase === 'synthesizing') && (
          <div className="py-8 flex flex-col items-center justify-center gap-2.5 text-center">
            <Loader2 className="w-6 h-6 text-[var(--accent)] animate-spin" aria-hidden="true" />
            <div className="text-xs font-semibold text-[var(--text-normal)]">{statusDetail || 'Connecting…'}</div>
            <p className="text-[11px] text-[var(--text-faint)] max-w-xs">
              {sessionPhase === 'connecting'
                ? 'Minting a short-lived BYOK ephemeral token and preparing your studio line…'
                : 'Turning your spoken thread into a starter paragraph & follow-up prompts…'}
            </p>
          </div>
        )}

        {/* LIVE SESSION STAGE */}
        {sessionPhase === 'live' && (
          <div className="space-y-3">
            {/* Live Status Bar + Timer + Controls */}
            <div className="p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--accent)]/45 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-normal)]">
                  <span
                    className={`w-2.5 h-2.5 rounded-full ${
                      hostSpeaking ? 'bg-emerald-400 animate-pulse' : 'bg-[var(--accent)] animate-pulse'
                    }`}
                  />
                  <span>
                    {selectedVoice.hostName} ({selectedVoice.voice})
                    {hostSpeaking ? ' · Speaking' : ' · Listening'}
                  </span>
                </div>
                <span className="text-[11px] font-mono text-[var(--text-muted)]">
                  {formatClock(elapsedSec)} / {formatClock(softCapSec)}
                </span>
              </div>

              {statusDetail && (
                <div className="text-[11px] text-[var(--text-muted)]">{statusDetail}</div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                {inputMode === 'voice' && (
                  <button
                    type="button"
                    onClick={handleToggleMute}
                    className={`px-3 py-1.5 rounded-lg border text-[11px] font-medium flex items-center gap-1.5 ${
                      muted
                        ? 'bg-rose-950/40 border-rose-700/50 text-rose-200'
                        : 'bg-[var(--bg-secondary)] border-[var(--border-subtle)] text-[var(--text-normal)]'
                    }`}
                  >
                    {muted ? <MicOff className="w-3.5 h-3.5" aria-hidden="true" /> : <Mic className="w-3.5 h-3.5" aria-hidden="true" />}
                    <span>{muted ? 'Muted' : 'Mic Live'}</span>
                  </button>
                )}

                {elapsedSec >= softCapSec - 15 && softCapSec < HARD_CAP_SEC - 30 && (
                  <button
                    type="button"
                    onClick={handleExtendSprint}
                    className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-normal)]"
                  >
                    +3 min
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void finalizeAndBuildOffRamp()}
                  className="ml-auto px-3 py-1.5 rounded-lg bg-rose-600/85 hover:bg-rose-600 text-white text-[11px] font-semibold flex items-center gap-1.5"
                >
                  <PhoneOff className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>End &amp; Build Off-Ramp</span>
                </button>
              </div>
            </div>

            {/* Live Golden Lines Tray */}
            <div className="p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-subtle)] space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold text-[var(--accent)] flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Live Golden Lines ({goldenLines.length})</span>
                </span>
                <span className="text-[10px] text-[var(--text-faint)]">Pinned silently while you talk</span>
              </div>
              {goldenLines.length === 0 ? (
                <p className="text-[11px] text-[var(--text-faint)]">
                  Keep thinking out loud — {selectedVoice.hostName} will quietly pin your sharpest spoken phrases here.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {goldenLines.map((gl) => (
                    <div
                      key={gl.id}
                      className="p-2 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] flex items-start justify-between gap-2 text-[11px]"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <p className="text-[var(--text-normal)] font-medium">&ldquo;{gl.quote}&rdquo;</p>
                        <p className="text-[10px] text-[var(--text-faint)]">{gl.whyItMatters}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleInsertGoldenLine(gl)}
                        className="px-2 py-1 rounded-md bg-[var(--accent)]/15 hover:bg-[var(--accent)]/25 text-[var(--accent)] text-[10px] font-medium shrink-0 flex items-center gap-1"
                      >
                        {gl.inserted ? <Check className="w-3 h-3" aria-hidden="true" /> : <Plus className="w-3 h-3" aria-hidden="true" />}
                        <span>{gl.inserted ? 'Added' : 'Drop'}</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Live Transcript Feed */}
            <div className="p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-subtle)] space-y-2 max-h-56 overflow-y-auto">
              {turns.map((t) => (
                <div key={t.id} className="text-xs leading-relaxed">
                  <span className={`font-semibold mr-1.5 ${t.role === 'user' ? 'text-sky-300' : 'text-[var(--accent)]'}`}>
                    {t.role === 'user' ? 'You:' : `${selectedVoice.hostName}:`}
                  </span>
                  <span className="text-[var(--text-normal)]">{t.text}</span>
                </div>
              ))}
              {liveUserDraft && (
                <div className="text-xs leading-relaxed opacity-75 italic">
                  <span className="font-semibold mr-1.5 text-sky-300">You:</span>
                  <span>{liveUserDraft}</span>
                </div>
              )}
              {liveHostDraft && (
                <div className="text-xs leading-relaxed opacity-75 italic">
                  <span className="font-semibold mr-1.5 text-[var(--accent)]">{selectedVoice.hostName}:</span>
                  <span>{liveHostDraft}</span>
                </div>
              )}
            </div>

            {/* Quiet Text Composer */}
            {inputMode === 'text' && (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={textInput}
                  onChange={(e) => setTextInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSendTextReply();
                    }
                  }}
                  placeholder={`Answer ${selectedVoice.hostName}…`}
                  className="flex-1 px-3 py-2 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-subtle)] text-xs text-[var(--text-normal)]"
                />
                <button
                  type="button"
                  disabled={isSendingText || !textInput.trim()}
                  onClick={() => void handleSendTextReply()}
                  className="px-3 py-2 rounded-xl bg-[var(--accent)] text-white text-xs font-semibold flex items-center gap-1 disabled:opacity-45"
                >
                  {isSendingText ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Send className="w-3.5 h-3.5" aria-hidden="true" />}
                  <span>Send</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* POST-CALL WRITING OFF-RAMP CARD */}
        {sessionPhase === 'offramp' && activeCompletedSession && (
          <div className="p-3.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--accent)]/50 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-[var(--text-normal)]">Writing Off-Ramp Ready</span>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-emerald-950/50 border border-emerald-700/40 text-emerald-300">
                  <HardDrive className="w-3 h-3" aria-hidden="true" />
                  Saved Locally
                </span>
              </div>
              <button
                type="button"
                disabled={uploadingSessionId === activeCompletedSession.id}
                onClick={() => void handleUploadToTurso(activeCompletedSession)}
                className="px-2.5 py-1 rounded-lg bg-sky-600/20 hover:bg-sky-600/30 border border-sky-500/45 text-sky-200 text-[11px] font-medium flex items-center gap-1.5 disabled:opacity-50"
              >
                {uploadingSessionId === activeCompletedSession.id ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : activeCompletedSession.cloudSynced ? (
                  <Check className="w-3.5 h-3.5 text-emerald-300" aria-hidden="true" />
                ) : (
                  <CloudUpload className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>{activeCompletedSession.cloudSynced ? 'Uploaded to Turso' : 'Upload to Turso'}</span>
              </button>
            </div>

            {activeCompletedSession.offRamp && (
              <div className="space-y-2 text-xs">
                <div>
                  <div className="text-[10px] uppercase tracking-wide text-[var(--text-faint)] font-semibold">Core Thread</div>
                  <p className="text-[var(--text-normal)] font-medium mt-0.5">
                    {activeCompletedSession.offRamp.coreThread}
                  </p>
                </div>
                <div className="p-2.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)]">
                  <div className="text-[10px] uppercase tracking-wide text-[var(--accent)] font-semibold mb-1">
                    Starter Opening Paragraph (In Your Voice)
                  </div>
                  <p className="text-xs leading-relaxed text-[var(--text-normal)]">
                    {activeCompletedSession.offRamp.openingParagraph}
                  </p>
                </div>
                {activeCompletedSession.offRamp.followUpPrompts.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] uppercase tracking-wide text-[var(--text-faint)] font-semibold">
                      Follow-Up Prompts
                    </div>
                    <ul className="list-disc pl-4 space-y-1 text-[11px] text-[var(--text-muted)]">
                      {activeCompletedSession.offRamp.followUpPrompts.map((p, idx) => (
                        <li key={idx}>{p}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => handleInsertFullOffRamp(activeCompletedSession)}
              className="w-full py-2 px-3 rounded-xl bg-[var(--accent)] hover:opacity-90 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
            >
              {insertedOffRamp ? <Check className="w-4 h-4" aria-hidden="true" /> : <Plus className="w-4 h-4" aria-hidden="true" />}
              <span>{insertedOffRamp ? 'Inserted into Solis Draft — Start Typing!' : 'Insert Off-Ramp & Golden Lines into Solis Draft'}</span>
            </button>
          </div>
        )}

        {/* RECENT LOCAL SESSIONS (Saved Automatically Locally + 1-Click Upload to Turso) */}
        {savedSessions.length > 0 && sessionPhase !== 'live' && sessionPhase !== 'connecting' && (
          <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-semibold text-[var(--text-muted)]">
                Saved Talk It Out Sessions ({savedSessions.length})
              </span>
              <span className="text-[10px] text-[var(--text-faint)]">Stored locally · upload anytime</span>
            </div>
            <div className="space-y-1.5 max-h-44 overflow-y-auto">
              {savedSessions.slice(0, 6).map((s) => (
                <div
                  key={s.id}
                  className="p-2.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 text-[11px]"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-[var(--text-normal)] truncate max-w-[190px]">
                      {s.draftTitle}
                    </div>
                    <div className="text-[10px] text-[var(--text-faint)]">
                      {s.hostName} · {s.goldenLines.length} Golden Lines · {formatClock(s.durationSec)}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveCompletedSession(s);
                        setSessionPhase('offramp');
                      }}
                      className="px-2 py-1 rounded-lg bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] text-[10px] text-[var(--text-normal)]"
                    >
                      Open
                    </button>
                    <button
                      type="button"
                      disabled={uploadingSessionId === s.id}
                      onClick={() => void handleUploadToTurso(s)}
                      title="Encrypt and upload this session to Turso Cloud"
                      className="px-2 py-1 rounded-lg bg-sky-600/20 hover:bg-sky-600/30 border border-sky-500/40 text-sky-200 text-[10px] font-medium flex items-center gap-1 disabled:opacity-45"
                    >
                      {uploadingSessionId === s.id ? (
                        <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                      ) : s.cloudSynced ? (
                        <Check className="w-3 h-3 text-emerald-300" aria-hidden="true" />
                      ) : (
                        <CloudUpload className="w-3 h-3" aria-hidden="true" />
                      )}
                      <span>{s.cloudSynced ? 'Turso' : 'Upload'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteSavedSession(s.id)}
                      title="Delete local session"
                      className="p-1 rounded-lg text-[var(--text-faint)] hover:text-rose-300"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
