'use client';

import React, { useState, useEffect, useMemo } from 'react';
import {
  Flame,
  Clock,
  Trophy,
  Calendar,
  Play,
  Pause,
  Check,
  FileText,
  Feather,
  BookOpen,
  RotateCcw,
} from 'lucide-react';
import { HabitGoal, HabitStats } from '@/types/habit';
import {
  createInitialTemporalContext,
  getLastNDaysPlainDates,
  getTemporalContext,
} from '@/lib/modernWeb';

interface HabitMeterProps {
  stats: HabitStats;
  goal: HabitGoal;
  mode?: 'reading' | 'writing';
  onUpdateGoal: (newGoal: HabitGoal) => void;
  onLogMinutes: (minutes: number) => void;
  onGenerateDailyNote: () => void;
  onOpenStreakCard?: () => void;
  onOpenWritingStudio?: () => void;
}

const DAILY_TARGET_PRESETS = [15, 20, 30, 45, 60] as const;

export const HabitMeter: React.FC<HabitMeterProps> = ({
  stats,
  goal,
  mode = 'reading',
  onUpdateGoal,
  onLogMinutes,
  onGenerateDailyNote,
  onOpenStreakCard,
  onOpenWritingStudio,
}) => {
  const isWritingMode = mode === 'writing';
  const [isTimerRunning, setIsTimerRunning] = useState(false);
  const [timerSeconds, setTimerSeconds] = useState(0);
  const [loggedFeedback, setLoggedFeedback] = useState<string | null>(null);
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(null);
  const [timeBanner, setTimeBanner] = useState(() => createInitialTemporalContext());

  useEffect(() => {
    const syncClock = () => setTimeBanner(getTemporalContext());
    const initId = window.setTimeout(syncClock, 0);
    const intervalId = window.setInterval(syncClock, 30_000);
    return () => {
      window.clearTimeout(initId);
      window.clearInterval(intervalId);
    };
  }, []);

  // Focus sprint timer
  useEffect(() => {
    if (!isTimerRunning) return;
    const interval = window.setInterval(() => {
      setTimerSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(interval);
  }, [isTimerRunning]);

  const showLoggedToast = (minutes: number) => {
    setLoggedFeedback(`+${minutes}m ${isWritingMode ? 'writing' : 'reading'} logged`);
    window.setTimeout(() => setLoggedFeedback(null), 2600);
  };

  const handleFinishTimer = () => {
    setIsTimerRunning(false);
    const minutes = Math.max(1, Math.round(timerSeconds / 60));
    onLogMinutes(minutes);
    setTimerSeconds(0);
    showLoggedToast(minutes);
  };

  const handleQuickLog = (minutes: number) => {
    onLogMinutes(minutes);
    showLoggedToast(minutes);
  };

  const progressPercent = Math.min(
    100,
    Math.round((stats.todayMinutes / Math.max(1, goal.dailyMinutesGoal)) * 100)
  );
  const remainingMinutes = Math.max(0, goal.dailyMinutesGoal - stats.todayMinutes);

  // Compute last 30 days synchronously via Temporal local PlainDates (zero setState-in-effect)
  const last30Days = useMemo(() => {
    // Depend on todayIso so rollover updates automatically at local midnight
    const _dayAnchor = timeBanner.todayIso;
    void _dayAnchor;
    return getLastNDaysPlainDates(30).map((item) => {
      const log = stats.history[item.dateKey];
      const readMins = log?.minutesRead || 0;
      const writeMins = log?.minutesWritten || 0;
      return {
        date: item.dateKey,
        displayLabel: item.displayLabel,
        readMins,
        writeMins,
        words: log?.wordsWritten || 0,
        totalMins: readMins + writeMins,
        completed: log?.completedDailyGoal || false,
        isToday: item.isToday,
      };
    });
  }, [stats.history, timeBanner.todayIso]);

  const selectedDay = useMemo(() => {
    if (selectedDayKey) {
      const found = last30Days.find((d) => d.date === selectedDayKey);
      if (found) return found;
    }
    return last30Days.find((d) => d.isToday) || last30Days[last30Days.length - 1] || null;
  }, [last30Days, selectedDayKey]);

  const activeDaysIn30 = useMemo(
    () => last30Days.filter((d) => d.totalMins > 0 || d.words > 0).length,
    [last30Days]
  );

  return (
    <div className="px-4 sm:px-6 py-5 sm:py-7 max-w-3xl mx-auto space-y-5 text-xs text-[var(--text-normal)] select-none">
      {/* Calm Editorial Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-amber-500/12 border border-amber-500/25 text-amber-500 flex items-center justify-center shrink-0">
            <Flame className="w-4.5 h-4.5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-serif font-semibold tracking-tight text-[var(--text-normal)]">
              Daily Rhythm &amp; Habits
            </h1>
            <p className="text-[11px] text-[var(--text-muted)] truncate">
              {timeBanner.formattedDate} · {timeBanner.formattedTime}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {onOpenWritingStudio && (
            <button
              type="button"
              onClick={onOpenWritingStudio}
              className="touch-target sm:min-h-0 px-2.5 py-1.5 rounded-xl bg-amber-500/12 hover:bg-amber-500/20 border border-amber-500/30 text-amber-500 font-medium flex items-center gap-1.5 transition-colors"
            >
              <Feather className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{isWritingMode ? 'Studio' : 'Solis'}</span>
            </button>
          )}

          {onOpenStreakCard && (
            <button
              type="button"
              onClick={onOpenStreakCard}
              className="touch-target sm:min-h-0 px-2.5 py-1.5 rounded-xl bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] text-[var(--text-normal)] font-medium flex items-center gap-1.5 transition-colors"
            >
              <Flame className="w-3.5 h-3.5 text-amber-500" aria-hidden="true" />
              <span>Streak Card</span>
            </button>
          )}

          <button
            type="button"
            onClick={onGenerateDailyNote}
            className="touch-target sm:min-h-0 px-3 py-1.5 rounded-xl bg-[var(--accent)] hover:opacity-90 text-white font-semibold flex items-center gap-1.5 transition-opacity"
          >
            <FileText className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Daily Note</span>
          </button>
        </div>
      </div>

      {/* 1. Unified Hero Today + Streak Ring Banner (with Inline Daily Target Selector) */}
      <section
        aria-label="Today's habit summary and daily target"
        className="rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-subtle)] overflow-hidden shadow-xs"
      >
        <div
          className="h-[3px] w-full bg-gradient-to-r from-[var(--accent)] via-amber-500/70 to-emerald-500/60"
          aria-hidden="true"
        />
        <div className="p-5 sm:p-6 space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
            {/* Progress Ring + Today Breakdown */}
            <div className="md:col-span-7 flex items-center gap-4">
              <div
                className="mwg-progress-ring-wrap shrink-0"
                style={{
                  ['--ring-size' as string]: '76px',
                  ['--ring-value' as string]: progressPercent,
                }}
              >
                <progress
                  className="mwg-progress-ring"
                  value={progressPercent}
                  max={100}
                  aria-label={`Today's unified habit goal progress: ${progressPercent}%`}
                  aria-valuetext={`${progressPercent}% of daily goal`}
                  style={{
                    ['--ring-value' as string]: progressPercent,
                    ['--ring-fill' as string]: progressPercent >= 100 ? '#10b981' : 'var(--accent)',
                  }}
                />
                <span className="mwg-progress-ring-label text-xs font-bold font-mono" aria-hidden="true">
                  {progressPercent}%
                </span>
              </div>

              <div className="space-y-1 min-w-0">
                <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--text-faint)]">
                  Today&apos;s Focus
                </div>
                <div className="flex items-baseline gap-1.5">
                  <span className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--text-normal)] font-mono">
                    {stats.todayMinutes}
                  </span>
                  <span className="text-xs text-[var(--text-muted)]">
                    / {goal.dailyMinutesGoal} min
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-[var(--text-muted)]">
                  <span className="inline-flex items-center gap-1">
                    <BookOpen className="w-3 h-3 text-[var(--accent)]" aria-hidden="true" />
                    {stats.todayReadingMinutes || 0}m read
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Feather className="w-3 h-3 text-amber-500" aria-hidden="true" />
                    {stats.todayWritingMinutes || 0}m write
                    {(stats.todayWordsWritten || 0) > 0 && ` (${stats.todayWordsWritten}w)`}
                  </span>
                </div>
                <div
                  className={`text-[11px] font-medium pt-0.5 ${
                    stats.todayCompleted ? 'text-emerald-500' : 'text-[var(--accent)]'
                  }`}
                >
                  {stats.todayCompleted
                    ? 'Daily goal reached — keep the calm momentum'
                    : `${remainingMinutes} min remaining for today's goal`}
                </div>
              </div>
            </div>

            {/* Compact Streak & Lifetime Metrics */}
            <div className="md:col-span-5 grid grid-cols-2 gap-2.5 md:border-l md:border-[var(--border-subtle)] md:pl-5">
              <div className="p-3 rounded-xl bg-[var(--bg-primary)]/70 border border-[var(--border-subtle)]/80 space-y-0.5">
                <div className="flex items-center gap-1 text-[10px] font-mono uppercase tracking-wider text-[var(--text-faint)]">
                  <Flame className="w-3 h-3 text-amber-500" aria-hidden="true" />
                  <span>Streak</span>
                </div>
                <div className="text-xl font-bold font-mono text-amber-500 leading-tight">
                  {stats.currentStreak}
                  <span className="text-[11px] font-sans font-normal text-[var(--text-muted)] ml-1">
                    {stats.currentStreak === 1 ? 'day' : 'days'}
                  </span>
                </div>
                <div className="text-[10px] text-[var(--text-faint)]">
                  Best: <strong className="text-[var(--text-muted)]">{stats.longestStreak}d</strong>
                </div>
              </div>

              <div className="p-3 rounded-xl bg-[var(--bg-primary)]/70 border border-[var(--border-subtle)]/80 space-y-0.5">
                <div className="flex items-center gap-1 text-[10px] font-mono uppercase tracking-wider text-[var(--text-faint)]">
                  <Trophy className="w-3 h-3 text-emerald-500" aria-hidden="true" />
                  <span>Lifetime</span>
                </div>
                <div className="text-xl font-bold font-mono text-emerald-500 leading-tight">
                  {(stats.totalMinutesAllTime / 60).toFixed(1)}
                  <span className="text-[11px] font-sans font-normal text-[var(--text-muted)] ml-1">
                    hrs
                  </span>
                </div>
                <div className="text-[10px] text-[var(--text-faint)] truncate">
                  {stats.totalDaysRead}d · {(stats.totalWordsWrittenAllTime || 0).toLocaleString()}w
                </div>
              </div>
            </div>
          </div>

          {/* Inline Daily Target Minutes Pill Bar */}
          <div className="pt-3.5 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2.5">
            <span className="text-[11px] text-[var(--text-muted)] font-medium">
              Daily target <span className="text-[var(--text-faint)]">(combined reading + writing)</span>
            </span>
            <div className="flex items-center gap-1" role="group" aria-label="Daily target minutes">
              {DAILY_TARGET_PRESETS.map((mins) => {
                const active = goal.dailyMinutesGoal === mins;
                return (
                  <button
                    key={mins}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onUpdateGoal({ ...goal, dailyMinutesGoal: mins })}
                    className={`px-2.5 py-1 rounded-lg font-mono text-[11px] transition-colors ${
                      active
                        ? 'bg-[var(--accent)] text-white font-semibold'
                        : 'bg-[var(--bg-primary)] border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-normal)] hover:bg-[var(--bg-tertiary)]'
                    }`}
                  >
                    {mins}m
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* 2. Tappable 30-Day Rhythm Heatmap */}
      <section
        aria-label="30-day reading and writing heatmap"
        className="p-5 rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-subtle)] space-y-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-[var(--accent)]" aria-hidden="true" />
            <h2 className="font-semibold text-sm text-[var(--text-normal)]">30-Day Rhythm</h2>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[var(--bg-primary)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
              {activeDaysIn30}/30 active
            </span>
          </div>

          <div className="flex items-center gap-3 text-[11px] text-[var(--text-muted)]">
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-xs bg-[var(--accent)] inline-block" aria-hidden="true" />
              Read
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-xs bg-amber-500 inline-block" aria-hidden="true" />
              Write
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500 inline-block" aria-hidden="true" />
              Both
            </span>
          </div>
        </div>

        <div className="grid grid-cols-10 sm:grid-cols-15 gap-1.5 p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-subtle)]/70">
          {last30Days.map((d) => {
            const hasRead = d.readMins > 0;
            const hasWrite = d.writeMins > 0 || d.words > 0;
            const isSelected = selectedDay?.date === d.date;

            let cellClass =
              'bg-[var(--bg-tertiary)] border border-[var(--border-subtle)]/70 text-[var(--text-faint)]';
            if (hasRead && hasWrite) {
              cellClass = 'bg-emerald-500 text-white font-bold border border-emerald-400/50';
            } else if (hasWrite) {
              cellClass = 'bg-amber-500 text-white font-bold border border-amber-400/50';
            } else if (d.readMins >= 20) {
              cellClass = 'bg-[var(--accent)] text-white font-bold border border-[var(--accent)]';
            } else if (hasRead) {
              cellClass = 'bg-[var(--accent)]/45 text-[var(--text-normal)] border border-[var(--accent)]/40';
            }

            return (
              <button
                key={d.date}
                type="button"
                onClick={() => setSelectedDayKey(d.date)}
                aria-pressed={isSelected}
                aria-label={`${d.displayLabel}: ${d.readMins}m read, ${d.writeMins}m written, ${d.words} words${d.completed ? ', goal met' : ''}`}
                title={`${d.displayLabel} (${d.date}): ${d.readMins}m read · ${d.writeMins}m written (${d.words}w)`}
                className={`aspect-square rounded-md transition-all hover:scale-110 flex items-center justify-center text-[10px] font-mono ${cellClass} ${
                  d.isToday
                    ? 'ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--bg-primary)]'
                    : isSelected
                    ? 'ring-2 ring-[var(--text-normal)]/60 ring-offset-1 ring-offset-[var(--bg-primary)]'
                    : ''
                }`}
              >
                {d.completed ? '◈' : ''}
              </button>
            );
          })}
        </div>

        {/* Mobile-Friendly Selected Day Detail Strip */}
        {selectedDay && (
          <div
            data-testid="heatmap-day-detail"
            className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[var(--bg-primary)]/80 border border-[var(--border-subtle)]/70 text-[11px]"
          >
            <div className="flex items-center gap-2">
              <span className="font-semibold text-[var(--text-normal)]">
                {selectedDay.isToday ? `Today (${selectedDay.displayLabel})` : selectedDay.displayLabel}
              </span>
              {selectedDay.completed && (
                <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/12 border border-emerald-500/30 text-emerald-500 text-[10px] font-semibold">
                  Goal met
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[var(--text-muted)] font-mono text-[11px]">
              <span>{selectedDay.readMins}m read</span>
              <span>{selectedDay.writeMins}m write</span>
              {selectedDay.words > 0 && <span>{selectedDay.words.toLocaleString()}w</span>}
            </div>
          </div>
        )}
      </section>

      {/* 3. Compact Mode-Aware Focus Timer */}
      <section
        aria-label={isWritingMode ? 'Focus writing sprint timer' : 'Deep reading sprint timer'}
        className="p-4 sm:p-5 rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-subtle)] space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-[var(--accent)]" aria-hidden="true" />
            <h2 className="font-semibold text-sm text-[var(--text-normal)]">
              {isWritingMode ? 'Focus Writing Sprint' : 'Deep Reading Sprint'}
            </h2>
          </div>
          {loggedFeedback && (
            <span className="text-emerald-500 text-[11px] font-medium flex items-center gap-1" role="status">
              <Check className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{loggedFeedback}</span>
            </span>
          )}
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-between gap-3.5 p-3.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-subtle)]/80">
          <div className="flex items-center gap-2.5">
            <div className="font-mono text-2xl sm:text-3xl font-bold text-[var(--text-normal)] tracking-wider tabular-nums">
              {Math.floor(timerSeconds / 60).toString().padStart(2, '0')}:
              {(timerSeconds % 60).toString().padStart(2, '0')}
            </div>
            {timerSeconds > 0 && !isTimerRunning && (
              <button
                type="button"
                onClick={() => setTimerSeconds(0)}
                aria-label="Reset sprint timer"
                title="Reset timer"
                className="p-1.5 rounded-lg text-[var(--text-faint)] hover:text-[var(--text-normal)] hover:bg-[var(--bg-tertiary)] transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => setIsTimerRunning(!isTimerRunning)}
              className={`touch-target sm:min-h-0 px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all ${
                isTimerRunning
                  ? 'bg-amber-500 hover:bg-amber-600 text-white'
                  : 'bg-[var(--accent)] hover:opacity-90 text-white'
              }`}
            >
              {isTimerRunning ? (
                <Pause className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <Play className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>
                {isTimerRunning
                  ? 'Pause'
                  : isWritingMode
                  ? 'Start Writing'
                  : 'Start Reading'}
              </span>
            </button>

            {timerSeconds > 0 && (
              <button
                type="button"
                onClick={handleFinishTimer}
                className="touch-target sm:min-h-0 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors"
              >
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Log</span>
              </button>
            )}

            <div className="flex items-center gap-1 pl-1 border-l border-[var(--border-subtle)]">
              {[5, 15, 30].map((mins) => (
                <button
                  key={mins}
                  type="button"
                  onClick={() => handleQuickLog(mins)}
                  className="touch-target sm:min-h-0 px-2.5 py-1.5 rounded-lg bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-normal)] font-mono text-[11px] transition-colors"
                  title={`Log ${mins} minutes of ${isWritingMode ? 'writing' : 'reading'}`}
                >
                  +{mins}m
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
