'use client';

import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  Sparkles,
  ChevronLeft,
  ChevronRight,
  Check,
  BookOpen,
  Quote,
  Brain,
  FileText,
  Trash2,
  RotateCcw,
  RefreshCw,
  Feather,
  Plus,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { HEADWAY_INSPIRATIONS } from '@/lib/inspirations/headwayInspirations';
import { HeadwayInspiration, WisdomState } from '@/types/flashcard';
import { Book } from '@/types/book';
import { SolisReflectionPayload } from '@/lib/appLinks';
import { getEffectiveReadingStatus } from '@/lib/readers/bookStatus';
import { formatResumeSpot } from '@/lib/readers/readingSuggestions';

interface DailyInspirationsProps {
  books: Book[];
  wisdomState: WisdomState;
  isGenerating?: boolean;
  onGenerateForBook: (book: Book) => Promise<string | void>;
  onGenerateAutoBatch: () => Promise<string | void>;
  onDeleteWisdom: (item: HeadwayInspiration) => void;
  onUndoDeleteWisdom: (item: HeadwayInspiration, prevState: WisdomState) => void;
  onRestoreStarters: () => void;
  onToggleShowStarters: (show: boolean) => void;
  onAddCardToDeck: (inspiration: HeadwayInspiration) => void;
  onSaveQuoteToNote: (quote: string, source: string) => void;
  onOpenBook?: (book: Book) => void;
  onReflectInSolis?: (payload: SolisReflectionPayload) => void;
}

interface CategoryAccent {
  hairline: string;
  wash: string;
  badge: string;
  quoteBorder: string;
  dot: string;
}

function getCategoryAccent(category?: string): CategoryAccent {
  const key = (category || '').toLowerCase();
  if (key.includes('habit') || key.includes('focus') || key.includes('productiv')) {
    return {
      hairline: 'from-amber-500/80 via-orange-400/50 to-transparent',
      wash: 'radial-gradient(circle at top right, rgba(245, 158, 11, 0.14), transparent 62%)',
      badge: 'bg-amber-500/12 border-amber-500/30 text-amber-500',
      quoteBorder: 'border-amber-500/60',
      dot: 'bg-amber-500',
    };
  }
  if (key.includes('mind') || key.includes('stoic') || key.includes('philos') || key.includes('mental')) {
    return {
      hairline: 'from-indigo-500/80 via-purple-400/50 to-transparent',
      wash: 'radial-gradient(circle at top right, rgba(139, 92, 246, 0.14), transparent 62%)',
      badge: 'bg-purple-500/12 border-purple-500/30 text-purple-500',
      quoteBorder: 'border-purple-500/60',
      dot: 'bg-purple-500',
    };
  }
  if (key.includes('grow') || key.includes('health') || key.includes('calm') || key.includes('life')) {
    return {
      hairline: 'from-emerald-500/80 via-teal-400/50 to-transparent',
      wash: 'radial-gradient(circle at top right, rgba(16, 185, 129, 0.13), transparent 62%)',
      badge: 'bg-emerald-500/12 border-emerald-500/30 text-emerald-500',
      quoteBorder: 'border-emerald-500/60',
      dot: 'bg-emerald-500',
    };
  }
  if (key.includes('creat') || key.includes('writ') || key.includes('comm')) {
    return {
      hairline: 'from-sky-500/80 via-cyan-400/50 to-transparent',
      wash: 'radial-gradient(circle at top right, rgba(14, 165, 233, 0.13), transparent 62%)',
      badge: 'bg-sky-500/12 border-sky-500/30 text-sky-500',
      quoteBorder: 'border-sky-500/60',
      dot: 'bg-sky-500',
    };
  }
  return {
    hairline: 'from-[var(--accent)] via-purple-400/40 to-transparent',
    wash: 'radial-gradient(circle at top right, rgba(124, 58, 237, 0.12), transparent 62%)',
    badge: 'bg-[var(--accent)]/12 border-[var(--accent)]/30 text-[var(--accent)]',
    quoteBorder: 'border-[var(--accent)]',
    dot: 'bg-[var(--accent)]',
  };
}

function formatSourceBadge(source?: HeadwayInspiration['source']): string {
  if (source === 'ai-gemini') return 'Gemini Flash';
  if (source === 'ai-local') return 'On-Device AI';
  if (source === 'heuristic') return 'Book Synthesis';
  return 'Starter';
}

export const DailyInspirations: React.FC<DailyInspirationsProps> = ({
  books,
  wisdomState,
  isGenerating = false,
  onGenerateForBook,
  onGenerateAutoBatch,
  onDeleteWisdom,
  onUndoDeleteWisdom,
  onRestoreStarters,
  onToggleShowStarters,
  onAddCardToDeck,
  onSaveQuoteToNote,
  onOpenBook,
  onReflectInSolis,
}) => {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [selectedBookId, setSelectedBookId] = useState<string>('');
  const [showControls, setShowControls] = useState(false);
  const [addedDeckId, setAddedDeckId] = useState<string | null>(null);
  const [savedNoteId, setSavedNoteId] = useState<string | null>(null);
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);
  const [undoEntry, setUndoEntry] = useState<{
    item: HeadwayInspiration;
    prevState: WisdomState;
  } | null>(null);
  const undoTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    };
  }, []);

  const deletedSet = useMemo(() => new Set(wisdomState.deletedIds), [wisdomState.deletedIds]);
  const bookMap = useMemo(() => new Map<string, Book>(books.map((b) => [b.id, b])), [books]);

  const personalItems = useMemo(
    () => wisdomState.items.filter((item) => !deletedSet.has(item.id)),
    [wisdomState.items, deletedSet]
  );

  const availableStarters = useMemo(
    () => HEADWAY_INSPIRATIONS.filter((item) => !deletedSet.has(item.id)),
    [deletedSet]
  );

  const hasDeletedStarters = useMemo(
    () => HEADWAY_INSPIRATIONS.some((item) => deletedSet.has(item.id)),
    [deletedSet]
  );

  // Starter cards auto-yield once personal book wisdoms exist (unless user explicitly toggles them back on)
  const shouldIncludeStarters = personalItems.length === 0 || Boolean(wisdomState.showStarters);
  const inspirations = useMemo(
    () => (shouldIncludeStarters ? [...personalItems, ...availableStarters] : personalItems),
    [personalItems, availableStarters, shouldIncludeStarters]
  );

  const safeIndex = inspirations.length > 0 ? Math.min(currentIndex, inspirations.length - 1) : 0;
  const current = inspirations[safeIndex] || null;
  const linkedBook = current?.bookId ? bookMap.get(current.bookId) : undefined;
  const accent = getCategoryAccent(current?.category);

  const activeBookChoice = selectedBookId ? bookMap.get(selectedBookId) : books[0];

  const handleAddToDeck = () => {
    if (!current) return;
    onAddCardToDeck(current);
    setAddedDeckId(current.id);
    window.setTimeout(() => setAddedDeckId(null), 2500);
  };

  const handleSaveToNote = () => {
    if (!current) return;
    onSaveQuoteToNote(current.quote, current.bookTitle);
    setSavedNoteId(current.id);
    window.setTimeout(() => setSavedNoteId(null), 2500);
  };

  const handleDeleteCurrent = () => {
    if (!current) return;
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    const prevSnapshot: WisdomState = {
      items: [...wisdomState.items],
      deletedIds: [...wisdomState.deletedIds],
      suppressedBookIds: [...wisdomState.suppressedBookIds],
      generatedBookIds: [...wisdomState.generatedBookIds],
      showStarters: wisdomState.showStarters,
    };
    const deletedItem = current;
    setUndoEntry({ item: deletedItem, prevState: prevSnapshot });
    onDeleteWisdom(deletedItem);
    setCurrentIndex((prev) => Math.max(0, Math.min(prev, inspirations.length - 2)));
    undoTimerRef.current = window.setTimeout(() => {
      setUndoEntry(null);
    }, 6500);
  };

  const handleUndo = () => {
    if (!undoEntry) return;
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    const { item, prevState } = undoEntry;
    setUndoEntry(null);
    onUndoDeleteWisdom(item, prevState);
  };

  return (
    <div
      className="h-full overflow-y-auto px-4 sm:px-6 py-5 sm:py-7 max-w-2xl mx-auto space-y-5 text-xs text-[var(--text-normal)]"
      data-wisdom-hub="true"
    >
      {/* Calm Editorial Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[var(--accent)]/12 border border-[var(--accent)]/25 flex items-center justify-center text-[var(--accent)] shrink-0">
            <Sparkles className="w-4 h-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-serif font-semibold tracking-tight text-[var(--text-normal)]">
              Daily Book Wisdom
            </h1>
            <p className="text-[11px] text-[var(--text-muted)] truncate">
              Quiet takeaways synthesized from your library &amp; highlights
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {inspirations.length > 0 && (
            <span className="text-[11px] text-[var(--text-faint)] font-mono px-2 py-1 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)]">
              {safeIndex + 1} / {inspirations.length}
            </span>
          )}
          <button
            type="button"
            onClick={() => setShowControls((prev) => !prev)}
            aria-expanded={showControls}
            aria-controls="wisdom-controls-panel"
            className={`touch-target sm:min-h-0 px-2.5 py-1.5 rounded-xl border text-xs font-medium flex items-center gap-1.5 transition-colors ${
              showControls
                ? 'bg-[var(--accent)]/12 border-[var(--accent)]/35 text-[var(--accent)]'
                : 'bg-[var(--bg-secondary)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-normal)] hover:bg-[var(--bg-tertiary)]'
            }`}
          >
            {isGenerating ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>{isGenerating ? 'Synthesizing…' : 'Generate'}</span>
          </button>
        </div>
      </div>

      {/* Collapsible Generate & Manage Drawer */}
      {showControls && (
        <div
          id="wisdom-controls-panel"
          className="p-3.5 rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-subtle)] space-y-3 animate-in fade-in"
        >
          <div className="flex flex-wrap items-center gap-2">
            {books.length > 0 && (
              <>
                <select
                  value={selectedBookId || books[0]?.id || ''}
                  onChange={(e) => setSelectedBookId(e.target.value)}
                  aria-label="Choose a book to generate wisdom from"
                  className="flex-1 min-w-[150px] px-2.5 py-1.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-subtle)] text-xs text-[var(--text-normal)] outline-none focus:border-[var(--accent)]"
                >
                  {books.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.title}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  disabled={isGenerating || !activeBookChoice}
                  onClick={async () => {
                    if (!activeBookChoice) return;
                    setStatusFeedback(null);
                    const msg = await onGenerateForBook(activeBookChoice);
                    if (typeof msg === 'string' && msg) setStatusFeedback(msg);
                  }}
                  className="touch-target sm:min-h-0 px-3 py-1.5 rounded-xl bg-[var(--accent)] hover:opacity-90 text-white font-semibold flex items-center gap-1.5 transition-opacity disabled:opacity-50"
                >
                  {isGenerating ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>{isGenerating ? 'Synthesizing…' : 'Generate Card'}</span>
                </button>

                <button
                  type="button"
                  disabled={isGenerating}
                  onClick={async () => {
                    setStatusFeedback(null);
                    const msg = await onGenerateAutoBatch();
                    if (typeof msg === 'string' && msg) setStatusFeedback(msg);
                  }}
                  className="touch-target sm:min-h-0 px-2.5 py-1.5 rounded-xl bg-[var(--bg-primary)] hover:bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] text-[var(--text-normal)] font-medium flex items-center gap-1.5 transition-colors disabled:opacity-50"
                  title="Automatically synthesize wisdom from recently read or highlighted books"
                >
                  <Sparkles className="w-3.5 h-3.5 text-amber-500" aria-hidden="true" />
                  <span>Scan My Books</span>
                </button>
              </>
            )}
          </div>

          {(personalItems.length > 0 || hasDeletedStarters) && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]/70 text-[11px]">
              <span className="text-[var(--text-faint)]">
                {personalItems.length} personal {personalItems.length === 1 ? 'card' : 'cards'} ·{' '}
                {availableStarters.length} starter {availableStarters.length === 1 ? 'card' : 'cards'}
              </span>
              <div className="flex items-center gap-2">
                {personalItems.length > 0 && availableStarters.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onToggleShowStarters(!wisdomState.showStarters)}
                    className="px-2 py-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-normal)] hover:bg-[var(--bg-tertiary)] transition-colors"
                  >
                    {wisdomState.showStarters ? 'Hide Starters' : 'Show Starters'}
                  </button>
                )}
                {hasDeletedStarters && (
                  <button
                    type="button"
                    onClick={onRestoreStarters}
                    className="px-2 py-1 rounded-lg text-[var(--accent)] hover:underline flex items-center gap-1"
                  >
                    <RotateCcw className="w-3 h-3" aria-hidden="true" />
                    <span>Restore Starters</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Generation Status Feedback */}
      {statusFeedback && (
        <div
          role="status"
          data-testid="wisdom-status-banner"
          className="px-3.5 py-2 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-subtle)] flex items-center justify-between gap-3 text-xs text-[var(--text-muted)]"
        >
          <span>{statusFeedback}</span>
          <button
            type="button"
            onClick={() => setStatusFeedback(null)}
            aria-label="Dismiss status message"
            className="p-1 rounded-lg text-[var(--text-faint)] hover:text-[var(--text-normal)] shrink-0"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Undo Delete Banner */}
      {undoEntry && (
        <div
          role="status"
          data-wisdom-undo="true"
          className="px-3.5 py-2.5 rounded-xl bg-[var(--bg-secondary)] border border-amber-500/40 flex items-center justify-between gap-3 text-xs shadow-sm"
        >
          <span className="truncate text-[var(--text-normal)]">
            Removed <strong>&ldquo;{undoEntry.item.headline}&rdquo;</strong>
          </span>
          <button
            type="button"
            onClick={handleUndo}
            className="touch-target sm:min-h-0 px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-semibold flex items-center gap-1 shrink-0 transition-colors"
          >
            <RotateCcw className="w-3 h-3" aria-hidden="true" />
            <span>Undo</span>
          </button>
        </div>
      )}

      {/* Editorial Celestial Hero Card or Empty State */}
      {current ? (
        <>
          <article
            data-wisdom-card="true"
            style={{ backgroundImage: accent.wash }}
            className="w-full rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-subtle)] shadow-sm overflow-hidden transition-colors"
          >
            {/* Subtle top category hairline */}
            <div className={`h-[3px] w-full bg-gradient-to-r ${accent.hairline}`} aria-hidden="true" />

            <div className="p-5 sm:p-7 space-y-5">
              {/* Top Meta Row */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`text-[10px] font-mono uppercase px-2.5 py-0.5 rounded-full border tracking-wider font-semibold ${accent.badge}`}
                  >
                    {current.category}
                  </span>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[var(--bg-primary)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
                    {formatSourceBadge(current.source)}
                  </span>
                </div>

                <span className="text-[11px] text-[var(--text-muted)] font-medium truncate max-w-[260px]">
                  {current.bookTitle}
                  {current.author ? ` · ${current.author}` : ''}
                </span>
              </div>

              {/* Editorial Serif Headline & Insight */}
              <div className="space-y-2.5">
                <h2 className="font-serif text-xl sm:text-2xl font-semibold leading-snug tracking-tight text-[var(--text-normal)]">
                  {current.headline}
                </h2>
                <p className="text-[13px] text-[var(--text-muted)] leading-relaxed">
                  {current.insight}
                </p>
              </div>

              {/* Minimalist Left-Bordered Blockquote */}
              <blockquote
                className={`pl-4 pr-3 py-3 rounded-r-xl bg-[var(--bg-primary)]/75 border-l-2 ${accent.quoteBorder} space-y-1.5`}
              >
                <div className="flex items-center gap-1.5 text-[var(--text-faint)] text-[10px] uppercase font-mono tracking-wider">
                  <Quote className="w-3 h-3" aria-hidden="true" />
                  <span>Passage</span>
                </div>
                <p className="font-serif italic text-sm text-[var(--text-normal)] leading-relaxed">
                  &ldquo;{current.quote}&rdquo;
                </p>
              </blockquote>

              {/* Actionable Micro-Step */}
              <div className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl bg-[var(--bg-primary)]/60 border border-[var(--border-subtle)]/70 text-[12px] text-[var(--text-muted)]">
                <span className={`w-1.5 h-1.5 rounded-full mt-1.5 shrink-0 ${accent.dot}`} aria-hidden="true" />
                <p className="leading-relaxed">
                  <strong className="text-[var(--text-normal)] font-semibold">Today&apos;s step: </strong>
                  {current.actionableStep}
                </p>
              </div>

              {/* Clean Single-Row Card Footer with Seamless Integrated Ghost Actions */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-4 border-t border-[var(--border-subtle)]">
                <div className="flex flex-wrap items-center gap-1.5">
                  {onReflectInSolis && (
                    <button
                      type="button"
                      onClick={() =>
                        onReflectInSolis({
                          bookId: current.bookId,
                          bookTitle: current.bookTitle,
                          bookAuthor: current.author,
                          resumeSpot: linkedBook ? formatResumeSpot(linkedBook) : current.headline,
                          progressPct: linkedBook ? Math.round((linkedBook.progress || 0) * 100) : undefined,
                          isFinished: linkedBook ? getEffectiveReadingStatus(linkedBook) === 'finished' : false,
                          quoteText: current.quote,
                          quoteLocation: current.headline,
                          source: 'home',
                        })
                      }
                      className="touch-target sm:min-h-0 px-3 py-1.5 rounded-xl bg-amber-500/12 hover:bg-amber-500/20 border border-amber-500/30 text-amber-500 text-xs font-semibold flex items-center gap-1.5 transition-colors"
                    >
                      <Feather className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Reflect in Solis</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleAddToDeck}
                    className="touch-target sm:min-h-0 px-3 py-1.5 rounded-xl bg-[var(--accent)]/12 hover:bg-[var(--accent)]/20 border border-[var(--accent)]/30 text-[var(--accent)] text-xs font-semibold flex items-center gap-1.5 transition-colors"
                  >
                    {addedDeckId === current.id ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-500" aria-hidden="true" />
                        <span>In Deck</span>
                      </>
                    ) : (
                      <>
                        <Brain className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Flashcard</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={handleSaveToNote}
                    title="Save quote to Brain Vault"
                    className="touch-target sm:min-h-0 px-2.5 py-1.5 rounded-xl text-[var(--text-muted)] hover:text-[var(--text-normal)] hover:bg-[var(--bg-tertiary)] text-xs font-medium flex items-center gap-1.5 transition-colors"
                  >
                    {savedNoteId === current.id ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-500" aria-hidden="true" />
                        <span>Saved</span>
                      </>
                    ) : (
                      <>
                        <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                        <span className="hidden sm:inline">Vault</span>
                      </>
                    )}
                  </button>

                  {linkedBook && onOpenBook && (
                    <button
                      type="button"
                      onClick={() => onOpenBook(linkedBook)}
                      title={`Open ${linkedBook.title}`}
                      className="touch-target sm:min-h-0 px-2.5 py-1.5 rounded-xl text-[var(--text-muted)] hover:text-[var(--text-normal)] hover:bg-[var(--bg-tertiary)] text-xs font-medium flex items-center gap-1.5 transition-colors"
                    >
                      <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
                      <span className="hidden sm:inline">Open</span>
                    </button>
                  )}
                </div>

                {/* Seamless Flush Ghost Delete + Quiet Prev / Next */}
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={handleDeleteCurrent}
                    aria-label="Delete this wisdom card"
                    title="Delete card"
                    className="touch-target sm:min-w-0 sm:min-h-0 p-1.5 rounded-lg text-[var(--text-faint)] hover:text-rose-500 hover:bg-rose-500/12 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>

                  {inspirations.length > 1 && (
                    <>
                      <span className="w-px h-4 bg-[var(--border-subtle)] mx-0.5" aria-hidden="true" />
                      <button
                        type="button"
                        aria-label="Previous wisdom card"
                        onClick={() =>
                          setCurrentIndex((prev) => (prev - 1 + inspirations.length) % inspirations.length)
                        }
                        className="touch-target sm:min-w-0 sm:min-h-0 p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-normal)] hover:bg-[var(--bg-tertiary)] transition-colors"
                      >
                        <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label="Next wisdom card"
                        onClick={() => setCurrentIndex((prev) => (prev + 1) % inspirations.length)}
                        className="touch-target sm:min-w-0 sm:min-h-0 p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-normal)] hover:bg-[var(--bg-tertiary)] transition-colors"
                      >
                        <ChevronRight className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          </article>

          {/* Compact Scrollable Card Strip for Instant Jumping */}
          {inspirations.length > 1 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-[var(--text-faint)] px-0.5">
                <span>Browse Deck</span>
                <span>{inspirations.length} cards</span>
              </div>
              <div
                role="tablist"
                aria-label="Wisdom cards"
                className="flex items-stretch gap-2 overflow-x-auto no-scrollbar pb-1 snap-x snap-proximity"
              >
                {inspirations.map((item, idx) => {
                  const isActive = idx === safeIndex;
                  const itemAccent = getCategoryAccent(item.category);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => setCurrentIndex(idx)}
                      className={`snap-start shrink-0 w-44 text-left p-2.5 rounded-xl border transition-all ${
                        isActive
                          ? 'bg-[var(--bg-secondary)] border-[var(--accent)] shadow-xs'
                          : 'bg-[var(--bg-secondary)]/55 border-[var(--border-subtle)] hover:bg-[var(--bg-secondary)] hover:border-[var(--border-focus)]'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-[10px] text-[var(--text-faint)] mb-1">
                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${itemAccent.dot}`} aria-hidden="true" />
                        <span className="truncate font-mono">{item.bookTitle}</span>
                      </div>
                      <p className="text-[11px] font-medium text-[var(--text-normal)] line-clamp-2 leading-snug">
                        {item.headline}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="py-12 px-6 rounded-2xl bg-[var(--bg-secondary)] border border-dashed border-[var(--border-subtle)] text-center space-y-3">
          <Sparkles className="w-7 h-7 text-[var(--accent)] mx-auto" aria-hidden="true" />
          <p className="text-sm font-serif font-semibold text-[var(--text-normal)]">
            No Wisdom cards yet
          </p>
          <p className="text-xs text-[var(--text-muted)] max-w-md mx-auto">
            Read 10% of a book, save a highlight, or click Generate to synthesize quiet takeaways from your library.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            {books.length > 0 && (
              <button
                type="button"
                disabled={isGenerating}
                onClick={() => void onGenerateAutoBatch()}
                className="px-3.5 py-2 rounded-xl bg-[var(--accent)] hover:opacity-90 text-white font-semibold text-xs flex items-center gap-1.5 transition-opacity"
              >
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Generate from My Books</span>
              </button>
            )}
            <button
              type="button"
              onClick={onRestoreStarters}
              className="px-3.5 py-2 rounded-xl bg-[var(--bg-primary)] hover:bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] text-[var(--text-normal)] font-medium text-xs flex items-center gap-1.5 transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Restore Starter Cards</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
