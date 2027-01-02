'use client';

import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import {
  Brain,
  RotateCw,
  Sparkles,
  Trash2,
  RotateCcw,
  Search,
  Layers,
  BookOpen,
  X,
} from 'lucide-react';
import { Flashcard, FlashcardGrade } from '@/types/flashcard';
import { isCardDue } from '@/lib/spacedRepetition/sm2';

interface FlashcardDeckProps {
  cards: Flashcard[];
  onReviewCard: (cardId: string, grade: FlashcardGrade) => void;
  onCreateSampleCards: () => void;
  onDeleteCard?: (cardId: string) => void;
  onRestoreCard?: (card: Flashcard) => void;
}

type DeckViewMode = 'study' | 'manage';

export const FlashcardDeck: React.FC<FlashcardDeckProps> = ({
  cards,
  onReviewCard,
  onCreateSampleCards,
  onDeleteCard,
  onRestoreCard,
}) => {
  const [viewMode, setViewMode] = useState<DeckViewMode>('study');
  const [isFlipped, setIsFlipped] = useState(false);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [undoCard, setUndoCard] = useState<Flashcard | null>(null);
  const undoTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    };
  }, []);

  const dueCards = useMemo(() => cards.filter(isCardDue), [cards]);
  const safeIndex = dueCards.length > 0 ? Math.min(currentIndex, dueCards.length - 1) : 0;
  const currentCard = dueCards[safeIndex] || null;

  const filteredCards = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return cards;
    return cards.filter(
      (c) =>
        c.front.toLowerCase().includes(q) ||
        c.back.toLowerCase().includes(q) ||
        (c.bookTitle || '').toLowerCase().includes(q) ||
        (c.tags || []).some((t) => t.toLowerCase().includes(q))
    );
  }, [cards, searchQuery]);

  const handleGrade = useCallback(
    (grade: FlashcardGrade) => {
      if (!currentCard) return;
      onReviewCard(currentCard.id, grade);
      setIsFlipped(false);
      if (safeIndex >= dueCards.length - 1) {
        setCurrentIndex(0);
      }
    },
    [currentCard, onReviewCard, safeIndex, dueCards.length]
  );

  const handleDeleteWithUndo = useCallback(
    (card: Flashcard) => {
      if (!onDeleteCard) return;
      if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
      setUndoCard(card);
      setIsFlipped(false);
      onDeleteCard(card.id);
      setCurrentIndex((prev) => Math.max(0, Math.min(prev, dueCards.length - 2)));
      undoTimerRef.current = window.setTimeout(() => {
        setUndoCard(null);
      }, 6500);
    },
    [onDeleteCard, dueCards.length]
  );

  const handleUndoDelete = () => {
    if (!undoCard || !onRestoreCard) return;
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    const restored = undoCard;
    setUndoCard(null);
    onRestoreCard(restored);
  };

  // Keyboard shortcuts in Study Mode: Space to flip, 1-4 to grade when flipped
  useEffect(() => {
    if (viewMode !== 'study' || !currentCard) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.code === 'Space') {
        e.preventDefault();
        setIsFlipped((prev) => !prev);
      } else if (isFlipped) {
        if (e.key === '1') {
          e.preventDefault();
          handleGrade('again');
        } else if (e.key === '2') {
          e.preventDefault();
          handleGrade('hard');
        } else if (e.key === '3') {
          e.preventDefault();
          handleGrade('good');
        } else if (e.key === '4') {
          e.preventDefault();
          handleGrade('easy');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewMode, currentCard, isFlipped, handleGrade]);

  const progressPct =
    dueCards.length > 0 ? Math.round(((safeIndex + (isFlipped ? 0.5 : 0)) / dueCards.length) * 100) : 100;

  return (
    <div className="px-4 sm:px-6 py-5 sm:py-7 max-w-2xl mx-auto space-y-5 text-xs text-[var(--text-normal)] select-none">
      {/* Calm Editorial Header + Study / Manage Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[var(--accent)]/12 border border-[var(--accent)]/25 text-[var(--accent)] flex items-center justify-center shrink-0">
            <Brain className="w-4 h-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-serif font-semibold tracking-tight text-[var(--text-normal)]">
              Recall Deck
            </h1>
            <p className="text-[11px] text-[var(--text-muted)]">
              SM-2 spaced repetition · {dueCards.length} due today · {cards.length} total
            </p>
          </div>
        </div>

        {/* Study / Manage Segmented Control */}
        <div
          role="tablist"
          aria-label="Flashcard deck mode"
          className="inline-flex items-center p-0.5 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-subtle)]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'study'}
            onClick={() => setViewMode('study')}
            className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold transition-colors ${
              viewMode === 'study'
                ? 'bg-[var(--accent)] text-white shadow-xs'
                : 'text-[var(--text-muted)] hover:text-[var(--text-normal)]'
            }`}
          >
            Study ({dueCards.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'manage'}
            onClick={() => setViewMode('manage')}
            className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition-colors ${
              viewMode === 'manage'
                ? 'bg-[var(--accent)] text-white shadow-xs'
                : 'text-[var(--text-muted)] hover:text-[var(--text-normal)]'
            }`}
          >
            <Layers className="w-3 h-3" aria-hidden="true" />
            <span>Manage ({cards.length})</span>
          </button>
        </div>
      </div>

      {/* Undo Delete Banner */}
      {undoCard && (
        <div
          role="status"
          data-flashcard-undo="true"
          className="px-3.5 py-2.5 rounded-xl bg-[var(--bg-secondary)] border border-amber-500/40 flex items-center justify-between gap-3 text-xs shadow-sm"
        >
          <span className="truncate text-[var(--text-normal)]">
            Removed card <strong>&ldquo;{undoCard.front}&rdquo;</strong>
          </span>
          {onRestoreCard && (
            <button
              type="button"
              onClick={handleUndoDelete}
              className="touch-target sm:min-h-0 px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-semibold flex items-center gap-1 shrink-0 transition-colors"
            >
              <RotateCcw className="w-3 h-3" aria-hidden="true" />
              <span>Undo</span>
            </button>
          )}
        </div>
      )}

      {viewMode === 'study' ? (
        dueCards.length === 0 || !currentCard ? (
          /* Caught-Up / Empty Study State */
          <div className="p-8 sm:p-10 rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-center space-y-4">
            <div className="w-14 h-14 rounded-2xl bg-[var(--accent)]/12 border border-[var(--accent)]/25 text-[var(--accent)] mx-auto flex items-center justify-center">
              <Sparkles className="w-6 h-6" aria-hidden="true" />
            </div>
            <div className="space-y-1">
              <h2 className="text-base font-serif font-semibold text-[var(--text-normal)]">
                {cards.length === 0 ? 'Your Recall Deck is Quiet' : 'All Caught Up for Today'}
              </h2>
              <p className="text-xs text-[var(--text-muted)] max-w-sm mx-auto leading-relaxed">
                {cards.length === 0
                  ? 'Turn highlights or Wisdom cards into active recall prompts to remember what you read.'
                  : 'Every scheduled card has been reviewed. Cards will resurface automatically as their SM-2 intervals mature.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={onCreateSampleCards}
                className="px-4 py-2 rounded-xl bg-[var(--accent)] hover:opacity-90 text-white font-semibold text-xs flex items-center gap-1.5 transition-opacity"
              >
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Generate from Highlights</span>
              </button>
              {cards.length > 0 && (
                <button
                  type="button"
                  onClick={() => setViewMode('manage')}
                  className="px-3.5 py-2 rounded-xl bg-[var(--bg-primary)] hover:bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] text-[var(--text-normal)] font-medium text-xs"
                >
                  Browse All {cards.length} Cards
                </button>
              )}
            </div>
          </div>
        ) : (
          /* Active Study Session */
          <div className="space-y-4">
            {/* Minimal Progress Bar */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-[var(--text-faint)] font-mono">
                <span>
                  Card {safeIndex + 1} of {dueCards.length}
                </span>
                <span>Interval: {currentCard.interval}d</span>
              </div>
              <div className="h-1 w-full rounded-full bg-[var(--bg-tertiary)] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
                  style={{ width: `${Math.max(4, progressPct)}%` }}
                />
              </div>
            </div>

            {/* Tactile Editorial Flip Card */}
            <div
              role="button"
              tabIndex={0}
              aria-label={isFlipped ? 'Flashcard answer revealed. Press Space to show prompt.' : 'Flashcard prompt. Press Space or click to reveal answer.'}
              onClick={() => setIsFlipped((prev) => !prev)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  setIsFlipped((prev) => !prev);
                }
              }}
              className="w-full min-h-[270px] rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-subtle)] hover:border-[var(--accent)]/60 transition-all cursor-pointer shadow-sm flex flex-col justify-between overflow-hidden group focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/50"
            >
              <div
                className={`h-[3px] w-full transition-colors ${
                  isFlipped
                    ? 'bg-gradient-to-r from-emerald-500/80 via-[var(--accent)]/60 to-transparent'
                    : 'bg-gradient-to-r from-[var(--accent)] via-purple-400/50 to-transparent'
                }`}
                aria-hidden="true"
              />

              <div className="p-6 sm:p-8 flex-1 flex flex-col justify-between gap-6">
                <div>
                  <div className="flex items-center justify-between gap-2 pb-3 border-b border-[var(--border-subtle)]/80 mb-5">
                    <span
                      className={`text-[10px] font-mono uppercase tracking-wider font-semibold ${
                        isFlipped ? 'text-emerald-500' : 'text-[var(--accent)]'
                      }`}
                    >
                      {isFlipped ? 'Answer · Insight' : 'Recall Prompt'}
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)] truncate max-w-[240px] flex items-center gap-1">
                      <BookOpen className="w-3 h-3 shrink-0 opacity-70" aria-hidden="true" />
                      <span className="truncate">{currentCard.bookTitle || 'Brain Vault Note'}</span>
                    </span>
                  </div>

                  {!isFlipped ? (
                    <div className="space-y-3 py-3 transition-opacity duration-200">
                      <h2 className="font-serif text-lg sm:text-xl font-semibold text-[var(--text-normal)] leading-relaxed">
                        {currentCard.front}
                      </h2>
                      <p className="text-[11px] text-[var(--text-faint)]">
                        Tap card or press <kbd className="px-1.5 py-0.5 rounded bg-[var(--bg-primary)] border border-[var(--border-subtle)] font-mono text-[10px]">Space</kbd> to flip
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3.5 py-2 animate-in fade-in">
                      <p className="text-[11px] text-[var(--text-faint)] line-clamp-1">
                        {currentCard.front}
                      </p>
                      <div className="pl-4 pr-3 py-3.5 rounded-r-xl bg-[var(--bg-primary)]/80 border-l-2 border-[var(--accent)] text-[var(--text-normal)] text-sm font-serif leading-relaxed whitespace-pre-line">
                        {currentCard.back}
                      </div>
                      {currentCard.citation && (
                        <div className="text-[11px] text-[var(--text-muted)] font-mono">
                          — {currentCard.citation}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Integrated Card Footer with Flush Ghost Delete */}
                <div className="flex items-center justify-between gap-2 pt-3 border-t border-[var(--border-subtle)]/80 text-[11px] text-[var(--text-faint)]">
                  <span className="flex items-center gap-1.5">
                    <RotateCw className="w-3 h-3 group-hover:rotate-180 transition-transform duration-300" aria-hidden="true" />
                    <span>{isFlipped ? 'Rate recall below (1–4)' : 'Tap to flip'}</span>
                  </span>

                  <div className="flex items-center gap-2">
                    <span className="font-mono">Ease {currentCard.easeFactor.toFixed(2)}</span>
                    {onDeleteCard && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteWithUndo(currentCard);
                        }}
                        aria-label="Delete this flashcard"
                        title="Delete card"
                        className="touch-target sm:min-w-0 sm:min-h-0 p-1.5 rounded-lg text-[var(--text-faint)] hover:text-rose-500 hover:bg-rose-500/12 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Theme-Safe SM-2 Rating Controls */}
            {isFlipped && (
              <div className="grid grid-cols-4 gap-2 animate-in fade-in pt-1">
                <button
                  type="button"
                  onClick={() => handleGrade('again')}
                  className="py-2.5 px-2.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-500 flex flex-col items-center gap-0.5 transition-colors"
                >
                  <span className="font-semibold text-xs flex items-center gap-1">
                    Again <kbd className="hidden sm:inline text-[9px] opacity-60 font-mono">1</kbd>
                  </span>
                  <span className="text-[10px] opacity-80 font-mono">&lt; 1d</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleGrade('hard')}
                  className="py-2.5 px-2.5 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-amber-500 flex flex-col items-center gap-0.5 transition-colors"
                >
                  <span className="font-semibold text-xs flex items-center gap-1">
                    Hard <kbd className="hidden sm:inline text-[9px] opacity-60 font-mono">2</kbd>
                  </span>
                  <span className="text-[10px] opacity-80 font-mono">
                    {Math.max(1, Math.round(currentCard.interval * 1.2))}d
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => handleGrade('good')}
                  className="py-2.5 px-2.5 rounded-xl bg-[var(--accent)]/10 hover:bg-[var(--accent)]/20 border border-[var(--accent)]/35 text-[var(--accent)] flex flex-col items-center gap-0.5 transition-colors"
                >
                  <span className="font-semibold text-xs flex items-center gap-1">
                    Good <kbd className="hidden sm:inline text-[9px] opacity-60 font-mono">3</kbd>
                  </span>
                  <span className="text-[10px] opacity-80 font-mono">
                    {Math.round((currentCard.interval || 1) * currentCard.easeFactor)}d
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => handleGrade('easy')}
                  className="py-2.5 px-2.5 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 text-emerald-500 flex flex-col items-center gap-0.5 transition-colors"
                >
                  <span className="font-semibold text-xs flex items-center gap-1">
                    Easy <kbd className="hidden sm:inline text-[9px] opacity-60 font-mono">4</kbd>
                  </span>
                  <span className="text-[10px] opacity-80 font-mono">
                    {Math.round((currentCard.interval || 1) * currentCard.easeFactor * 1.3)}d
                  </span>
                </button>
              </div>
            )}
          </div>
        )
      ) : (
        /* Manage Deck View */
        <div className="space-y-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[180px]">
              <Search
                className="w-3.5 h-3.5 text-[var(--text-faint)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search cards, books, or tags…"
                aria-label="Search flashcards"
                className="w-full pl-8 pr-8 py-2 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-xs text-[var(--text-normal)] placeholder:text-[var(--text-faint)] outline-none focus:border-[var(--accent)]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-faint)] hover:text-[var(--text-normal)]"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={onCreateSampleCards}
              className="touch-target sm:min-h-0 px-3 py-2 rounded-xl bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] text-[var(--text-normal)] font-medium flex items-center gap-1.5 transition-colors"
            >
              <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" aria-hidden="true" />
              <span>From Highlights</span>
            </button>
          </div>

          {filteredCards.length === 0 ? (
            <div className="py-10 px-6 rounded-2xl bg-[var(--bg-secondary)] border border-dashed border-[var(--border-subtle)] text-center space-y-1.5">
              <p className="text-sm font-serif font-semibold text-[var(--text-normal)]">
                {cards.length === 0 ? 'No flashcards yet' : 'No matching flashcards'}
              </p>
              <p className="text-xs text-[var(--text-muted)]">
                {cards.length === 0
                  ? 'Generate cards from your highlights or add them directly from Daily Book Wisdom.'
                  : 'Try another keyword or clear your search filter.'}
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredCards.map((card) => {
                const due = isCardDue(card);
                return (
                  <article
                    key={card.id}
                    className="p-4 rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-subtle)] space-y-2.5 transition-colors hover:border-[var(--border-focus)]"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                          <span
                            className={`px-2 py-0.5 rounded-full font-mono border ${
                              due
                                ? 'bg-[var(--accent)]/12 border-[var(--accent)]/30 text-[var(--accent)] font-semibold'
                                : 'bg-[var(--bg-primary)] border-[var(--border-subtle)] text-[var(--text-faint)]'
                            }`}
                          >
                            {due ? 'Due now' : `Next: ${card.nextReviewDate}`}
                          </span>
                          <span className="text-[var(--text-muted)] truncate">
                            {card.bookTitle || 'Brain Vault'}
                          </span>
                          <span className="text-[var(--text-faint)] font-mono">
                            · {card.interval}d · Ease {card.easeFactor.toFixed(1)}
                          </span>
                        </div>
                        <h3 className="font-serif text-sm font-semibold text-[var(--text-normal)] leading-snug">
                          {card.front}
                        </h3>
                      </div>

                      {onDeleteCard && (
                        <button
                          type="button"
                          onClick={() => handleDeleteWithUndo(card)}
                          aria-label={`Delete card ${card.front}`}
                          title="Delete card"
                          className="touch-target sm:min-w-0 sm:min-h-0 p-1.5 rounded-lg text-[var(--text-faint)] hover:text-rose-500 hover:bg-rose-500/12 transition-colors shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>

                    <p className="text-xs text-[var(--text-muted)] leading-relaxed line-clamp-2 pl-3 border-l-2 border-[var(--border-subtle)]">
                      {card.back}
                    </p>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
