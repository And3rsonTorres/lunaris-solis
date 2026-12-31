import { Book, BookHighlight } from '@/types/book';
import {
  PodcastAppOrigin,
  PodcastEpisode,
  PodcastExternalSource,
  PodcastFormat,
  PodcastLength,
  PodcastShowNotes,
  PodcastTurn,
  WritingEntry,
} from '@/types/writing';
import { callGeminiProxyDetailed } from '@/lib/ai/geminiClient';
import {
  ExternalArticleContext,
  ExtractedBookContext,
} from '@/lib/audio/bookContextExtractor';

export interface PodcastGenerationInput {
  appOrigin: PodcastAppOrigin;
  format: PodcastFormat;
  length: PodcastLength;
  /** Solis active draft or selected archive drafts */
  drafts?: Array<{ id: string; title: string; content: string }>;
  /** Lunaris selected books (1 for previously-on; 1-3 for book-club) */
  books?: Book[];
  /** Real prose extracted deterministically from IndexedDB book blobs/transcripts */
  bookContexts?: ExtractedBookContext[];
  /** Optional SSRF-safe fetched external web articles/essays/reviews */
  externalArticles?: ExternalArticleContext[];
  /** User-selected focus keywords from the book title, DB prose, or custom input */
  focusKeywords?: string[];
  /** Opt-in live Google Search grounding (requires BYOK Gemini key; ignored on spoiler-free previously-on) */
  enableWebSearch?: boolean;
  /** Explicitly selected highlights (already user-chosen or spoiler-filtered) */
  highlights?: BookHighlight[];
  /** Override 2-host vs solo mode for any format */
  twoHostOverride?: boolean;
  hostAVoice?: string;
  hostBVoice?: string;
  hostAName?: string;
  hostBName?: string;
  /** Optional BYOK Gemini API key (never falls back to a server key) */
  apiKey?: string;
  /** Optional live progress callback for multi-act script synthesis */
  onProgress?: (message: string) => void;
}

export const FORMAT_META: Record<
  PodcastFormat,
  {
    label: string;
    shortLabel: string;
    description: string;
    twoHost: boolean;
    defaultHostA: string;
    defaultHostB: string;
  }
> = {
  'deep-dive': {
    label: 'Two-Host Deep Dive',
    shortLabel: 'Deep Dive',
    description: 'Two hosts unpack your ideas, draw hidden connections, and challenge blind spots.',
    twoHost: true,
    defaultHostA: 'Maya',
    defaultHostB: 'Leo',
  },
  'solo-essay': {
    label: 'Solo Reflective Essay',
    shortLabel: 'Solo Essay',
    description: 'One calm narrator expands your writing into a polished spoken essay with takeaways.',
    twoHost: false,
    defaultHostA: 'Solis Narrator',
    defaultHostB: 'Solis Narrator',
  },
  socratic: {
    label: 'Socratic Critique',
    shortLabel: 'Socratic',
    description: 'A sharp interviewer challenges assumptions in your draft while a defender responds.',
    twoHost: true,
    defaultHostA: 'Clara',
    defaultHostB: 'Julian',
  },
  'previously-on': {
    label: 'Previously On… (Spoiler-Free)',
    shortLabel: 'Previously On…',
    description: 'Insightful 2-host catch-up grounded in the exact chapters you read — zero spoilers.',
    twoHost: true,
    defaultHostA: 'Nora',
    defaultHostB: 'Theo',
  },
  'book-club': {
    label: 'Two-Host Book Club',
    shortLabel: 'Book Club',
    description: 'Two hosts debate core arguments, real passages, and tensions across 1–3 books.',
    twoHost: true,
    defaultHostA: 'Nora',
    defaultHostB: 'Theo',
  },
};

export const LENGTH_TURN_TARGETS: Record<
  PodcastLength,
  { min: number; max: number; minWords: number; label: string }
> = {
  short: { min: 8, max: 10, minWords: 340, label: '~2.5–3 min' },
  standard: { min: 12, max: 16, minWords: 720, label: '~5–6 min' },
  deep: { min: 18, max: 24, minWords: 1200, label: '~8–10 min' },
};

/**
 * Guarantees two unmistakably distinct neural voices on 2-host episodes.
 */
export function ensureDistinctHostVoices(
  twoHost: boolean,
  hostAVoice: string,
  hostBVoice: string
): { hostAVoice: string; hostBVoice: string } {
  const voiceA = hostAVoice?.trim() || 'Kore';
  let voiceB = hostBVoice?.trim() || 'Puck';
  if (twoHost && voiceA === voiceB) {
    voiceB = voiceA === 'Puck' ? 'Charon' : voiceA === 'Kore' ? 'Puck' : 'Kore';
  }
  return { hostAVoice: voiceA, hostBVoice: voiceB };
}

/**
 * Recognizes any reasonable model label for Host B ("hostB", "host_b", "Host B", "speaker 2",
 * or the co-host's actual name) so 2-host dialogues never silently collapse into 1 voice.
 */
export function resolveSpeakerRole(
  rawSpeaker: unknown,
  twoHost: boolean,
  hostBName: string
): 'hostA' | 'hostB' {
  if (!twoHost) return 'hostA';
  const s = String(rawSpeaker || '').trim().toLowerCase();
  if (!s) return 'hostA';
  const bLower = hostBName.trim().toLowerCase();
  if (
    s === 'hostb' ||
    s === 'host_b' ||
    s === 'host b' ||
    s === 'host-b' ||
    s === 'b' ||
    s === 'speaker2' ||
    s === 'speaker_2' ||
    s === 'speaker 2' ||
    s === 'cohost' ||
    s === 'co-host' ||
    (bLower.length >= 2 && (s === bLower || s.includes(bLower)))
  ) {
    return 'hostB';
  }
  return 'hostA';
}

/**
 * Enforces genuine back-and-forth alternation when a 2-host script accidentally collapses
 * into >75% one speaker.
 */
export function enforceTwoHostBalance(
  turns: PodcastTurn[],
  twoHost: boolean,
  hostAName: string,
  hostBName: string
): PodcastTurn[] {
  if (!twoHost || turns.length < 2) return turns;
  const hostBCount = turns.filter((t) => t.speaker === 'hostB').length;
  if (hostBCount >= Math.max(1, Math.floor(turns.length * 0.25))) {
    return turns;
  }
  return turns.map((t, idx) => {
    const isB = idx % 2 === 1;
    return {
      ...t,
      speaker: isB ? 'hostB' : 'hostA',
      speakerName: isB ? hostBName : hostAName,
    };
  });
}

export function countEpisodeWords(turns: PodcastTurn[]): number {
  return turns.reduce(
    (sum, t) => sum + t.text.trim().split(/\s+/).filter(Boolean).length,
    0
  );
}

export interface ScriptQualityReport {
  ok: boolean;
  wordCount: number;
  turnCount: number;
  hostBShare: number;
  issues: string[];
}

/**
 * Strict quality gate ensuring generated episodes are genuine, multi-voice, full-length
 * podcast dialogues rather than 30-second single-voice read-aloud stubs.
 */
export function validatePodcastScriptQuality(
  turns: PodcastTurn[],
  opts: { twoHost: boolean; minWords: number; minTurns: number }
): ScriptQualityReport {
  const wordCount = countEpisodeWords(turns);
  const turnCount = turns.length;
  const hostBCount = turns.filter((t) => t.speaker === 'hostB').length;
  const hostBShare = turnCount > 0 ? hostBCount / turnCount : 0;
  const issues: string[] = [];

  if (turnCount < Math.max(4, Math.floor(opts.minTurns * 0.75))) {
    issues.push(`too few turns (${turnCount} < ${opts.minTurns})`);
  }
  if (wordCount < Math.floor(opts.minWords * 0.75)) {
    issues.push(`script too short (${wordCount} words < ${opts.minWords} target)`);
  }
  if (opts.twoHost && hostBShare < 0.25) {
    issues.push(`two-host episode collapsed to 1 voice (${Math.round(hostBShare * 100)}% hostB)`);
  }

  return { ok: issues.length === 0, wordCount, turnCount, hostBShare, issues };
}

function cleanText(raw: string, maxLen = 900): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, maxLen - 1).trimEnd()}…`;
}

function extractSentences(text: string, maxCount = 6): string[] {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\[(?:Chapter|Page)[^\]]*\]/gi, '\n')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/^[-*#>\s]+/, '').trim())
    .filter((s) => s.length >= 36 && s.length <= 240 && /^[A-Z"']/.test(s) && /[.!?]["']?$/.test(s))
    .slice(0, maxCount);
}

/**
 * Strictly filters a book's highlights to only those at or before the reader's
 * current progress so "Previously On…" briefings can NEVER spoil ahead.
 */
export function filterSpoilerFreeHighlights(
  book: Book,
  highlights: BookHighlight[]
): { allowed: BookHighlight[]; capLabel: string } {
  const pct = Math.round(Math.min(1, Math.max(0, book.progress || 0)) * 100);
  const forBook = highlights.filter((h) => h.bookId === book.id && h.text?.trim());

  if (book.format === 'pdf' && book.currentPage && book.currentPage > 0) {
    const capPage = book.currentPage;
    const allowed = forBook.filter(
      (h) => typeof h.pageNumber !== 'number' || h.pageNumber <= capPage
    );
    return {
      allowed,
      capLabel: `Spoiler-Free · Capped at Page ${capPage} (${pct}%)`,
    };
  }

  if (book.format === 'epub') {
    let capChapterIdx: number | null = null;
    if (book.currentCfi) {
      const m = book.currentCfi.match(/ch:(\d+)/i);
      if (m) capChapterIdx = Number(m[1]);
    }
    if (capChapterIdx === null && book.currentPage && book.currentPage > 0) {
      capChapterIdx = Math.max(0, book.currentPage - 1);
    }
    if (capChapterIdx !== null) {
      const allowed = forBook.filter(
        (h) => typeof h.chapterIndex !== 'number' || h.chapterIndex <= capChapterIdx!
      );
      return {
        allowed,
        capLabel: `Spoiler-Free · Capped at Ch. ${capChapterIdx + 1} (${pct}%)`,
      };
    }
  }

  return {
    allowed: forBook,
    capLabel: `Spoiler-Free · Capped at ${pct}% progress`,
  };
}

/**
 * Pure BYOK 3-tier Podcast Script & Show Notes Synthesizer with strict depth, grounding,
 * and 2-host enforcement:
 * 1. BYOK Gemini 4 Hydrogen (with automatic quality gate & 1-shot expansion retry)
 * 2. Chrome On-Device Built-in AI (window.LanguageModel / window.ai.languageModel)
 * 3. Offline heuristic synthesizer (grounded in extracted book prose + drafts + highlights)
 */
export async function generatePodcastEpisode(
  input: PodcastGenerationInput
): Promise<PodcastEpisode> {
  const meta = FORMAT_META[input.format];
  const isTwoHost = input.twoHostOverride !== undefined ? input.twoHostOverride : meta.twoHost;
  const turnTarget = LENGTH_TURN_TARGETS[input.length];
  const hostAName = input.hostAName?.trim() || meta.defaultHostA;
  const hostBName = isTwoHost
    ? (input.hostBName?.trim() || (meta.defaultHostB !== hostAName ? meta.defaultHostB : 'Leo'))
    : hostAName;
  const { hostAVoice, hostBVoice } = ensureDistinctHostVoices(
    isTwoHost,
    input.hostAVoice || 'Kore',
    input.hostBVoice || 'Puck'
  );

  const drafts = (input.drafts || []).filter((d) => d.content?.trim() || d.title?.trim());
  const books = (input.books || []).filter((b) => b.id && b.title?.trim());
  const bookContexts = input.bookContexts || [];

  let spoilerCapLabel: string | undefined;
  let effectiveHighlights = (input.highlights || []).filter((h) => h.text?.trim());

  if (input.format === 'previously-on') {
    if (books.length > 0) {
      const filtered = filterSpoilerFreeHighlights(books[0], effectiveHighlights);
      effectiveHighlights = filtered.allowed;
      spoilerCapLabel = filtered.capLabel;
    } else {
      spoilerCapLabel = 'Spoiler-Free · Capped at 0% progress';
    }
  }

  const contextBlocks: string[] = [];
  const groundingParts: string[] = [];

  if (drafts.length > 0) {
    drafts.slice(0, 5).forEach((d, idx) => {
      const excerpt = cleanText(d.content, 3600);
      contextBlocks.push(
        `Draft ${idx + 1} — "${d.title || 'Untitled Reflection'}":\n${excerpt}`
      );
    });
    groundingParts.push(`${drafts.length} draft${drafts.length === 1 ? '' : 's'}`);
  }

  if (books.length > 0) {
    books.slice(0, 3).forEach((b, idx) => {
      const pct = Math.round((b.progress || 0) * 100);
      const extracted = bookContexts.find((c) => c.bookId === b.id);
      const parts = [
        `Book ${idx + 1} — "${b.title}" by ${b.author || 'Unknown Author'} (${pct}% read)`,
      ];
      if (extracted?.grounded && extracted.text.trim()) {
        parts.push(`Extracted Book Content (${extracted.scopeLabel}):\n${extracted.text}`);
        groundingParts.push(`${(extracted.charCount / 1000).toFixed(1)}k chars (${extracted.scopeLabel})`);
      } else {
        if (b.recentQuotes && b.recentQuotes.length > 0) {
          parts.push(
            `Recent passages read: ${b.recentQuotes
              .slice(0, 4)
              .map((q) => `"${cleanText(q.text, 220)}" (${q.locationLabel})`)
              .join(' | ')}`
          );
        }
        if (input.format !== 'previously-on') {
          if (b.summary?.trim()) parts.push(`Summary: ${cleanText(b.summary, 400)}`);
          if (b.keyTakeaways?.length) parts.push(`Takeaways: ${b.keyTakeaways.slice(0, 4).join(' | ')}`);
        }
        groundingParts.push(`${b.title} metadata`);
      }
      contextBlocks.push(parts.join('\n'));
    });
  }

  if (effectiveHighlights.length > 0) {
    contextBlocks.push(
      `Reader's Own Highlights & Margin Notes:\n${effectiveHighlights
        .slice(0, 10)
        .map(
          (h, i) =>
            `${i + 1}. "${cleanText(h.text, 240)}"${h.note ? ` — Reader's margin note: ${cleanText(h.note, 140)}` : ''}`
        )
        .join('\n')}`
    );
    groundingParts.push(`${effectiveHighlights.length} highlight${effectiveHighlights.length === 1 ? '' : 's'}`);
  }

  const focusKeywords = (input.focusKeywords || [])
    .map((k) => k.trim())
    .filter((k) => k.length >= 2)
    .slice(0, 8);
  if (focusKeywords.length > 0) {
    groundingParts.push(`Keywords: ${focusKeywords.slice(0, 4).join(', ')}`);
  }

  const externalArticles = (input.externalArticles || []).slice(0, 3);
  if (externalArticles.length > 0) {
    contextBlocks.push(
      `External Web Articles & Research Sources:\n${externalArticles
        .map(
          (a, i) =>
            `External Source ${i + 1} — "${a.title}" (${a.url}):\n${a.text.slice(0, 4_500)}`
        )
        .join('\n\n')}`
    );
    groundingParts.push(`${externalArticles.length} external article${externalArticles.length === 1 ? '' : 's'}`);
  }

  const useWebSearch = Boolean(input.enableWebSearch && input.format !== 'previously-on');
  if (useWebSearch) {
    groundingParts.push('Live Web Research');
  }

  const totalDraftWords = drafts.reduce((sum, d) => {
    const m = `${d.title || ''} ${d.content || ''}`.trim().match(/\S+/g);
    return sum + (m ? m.length : 0);
  }, 0);
  const isSolisSpark = input.appOrigin === 'solis' && books.length === 0 && totalDraftWords > 0 && totalDraftWords < 120;
  if (isSolisSpark) {
    groundingParts.push(`Spark Expansion (${totalDraftWords}w seed)`);
  }

  const groundingLabel =
    groundingParts.length > 0 ? `Grounded in ${groundingParts.join(' · ')}` : undefined;

  const spoilerRule =
    input.format === 'previously-on'
      ? `\nCRITICAL SPOILER RULE (${spoilerCapLabel || 'Spoiler-Free'}): NEVER reveal plot twists, endings, or ideas beyond the extracted chapters/pages below. Stay strictly within what the reader has already reached.\n`
      : '';

  const sparkExpansionRule = isSolisSpark
    ? `\nSOLIS SPARK EXPANSION MODE (Compact ${totalDraftWords}-word seed note):
- The writer gave you a short raw spark, NOT a finished essay. NEVER pad by repeating their 2–3 sentences over and over.
- Treat their note as a live hypothesis: (1) steelman the sharpest underlying claim, (2) bring in concrete analogies, psychological/historical frameworks, or attached external research/highlights, (3) stress-test the boundary condition where the idea breaks down, and (4) end with concrete next-paragraph hooks that make the writer eager to return to Solis and expand the draft.\n`
    : '';

  const keywordRule =
    focusKeywords.length > 0
      ? `\nLISTENER-CHOSEN FOCUS KEYWORDS: ${focusKeywords.map((k) => `"${k}"`).join(', ')}. Weave these exact themes/topics actively into the hosts' analysis, questions, and examples${useWebSearch ? ' — and use Google Search to pull real context connecting the book to these keywords' : ''}.\n`
      : '';

  const externalRule =
    externalArticles.length > 0 || useWebSearch
      ? `\nEXTERNAL CONTEXT & RESEARCH RULE: Synthesize the user's books/notes alongside ${externalArticles.length > 0 ? 'the provided external articles' : 'authoritative public context from live web search'}—draw sharp comparisons, historical/author context, critical reception, or real-world counter-examples so it feels like a deeply researched podcast.\n`
      : '';

  const speakerRule = isTwoHost
    ? `STRICT TWO-HOST HUMAN DIALOGUE RULES:
- Use EXACT speaker keys "hostA" (${hostAName}) and "hostB" (${hostBName}), alternating naturally so BOTH hosts speak ~45–55% of the turns.
- ${hostAName} (hostA) is a warm, insightful studio host who frames concrete arguments, scenes, and patterns from the text in crisp spoken English (use contractions like "it's", "that's", "don't").
- ${hostBName} (hostB) is a grounded, curious co-host who reacts spontaneously ("Wait—hold on...", "Oh, that's huge...", "Right, and here's the twist..."), challenges claims with counter-examples, and weaves in highlights/research.
- Include an optional short "delivery" tone hint on each turn (3–6 words, e.g. "warm and curious", "playfully skeptical", "thoughtful and unhurried", "animated realization") so the studio voice actor changes inflection naturally.
- You may occasionally use subtle inline vocal pauses like <short pause> or <breath> (at most once every 3–4 turns) where a real human host would pause for emphasis — NEVER use square-bracket stage directions like [laughs] or (pause).
- Every turn MUST be 3–6 natural spoken sentences (55–95 words). NEVER read quotes verbatim like a textbook or robot — unpack the meaning, tension, and stakes.`
    : `STRICT SOLO NARRATOR RULES:
- Use ONLY speaker key "hostA" (${hostAName}), broken into rich spoken segments of 4–6 sentences (65–95 words each).
- Include a short "delivery" tone hint on each turn (e.g. "calm and reflective", "warm, leaning in").
- Synthesize meaning, hidden connections, and real-world stakes — NEVER just read the source text out loud.`;

  const systemInstruction =
    'You are an executive podcast producer creating NPR/NotebookLM-caliber human audio conversations. Your hosts speak like real people in a studio—using natural contractions, genuine reactions, rhetorical pushback, and varied pacing—never robotic TTS prose or markdown formatting. You ALWAYS obey target turn counts, word counts, and strict JSON schemas.';

  const fullContextStr =
    contextBlocks.join('\n\n') ||
    'A reflective journal entry exploring clarity, attention, and deliberate craft.';

  const basePrompt = `Create a substantive podcast episode in the "${meta.label}" style.

HARD LENGTH & QUALITY REQUIREMENTS:
- Total turns: ${turnTarget.min}–${turnTarget.max} turns.
- Total spoken word count across all turns: AT LEAST ${turnTarget.minWords} words (${turnTarget.label} at a relaxed conversational pace).
- No markdown asterisks, no square-bracket stage directions like "[laughs]" or "(pause)", no robotic "Let's read quote number 1".
${spoilerRule}${sparkExpansionRule}${keywordRule}${externalRule}
${speakerRule}

Source Material (ground EVERY insight and turn in concrete details from this text):
${fullContextStr}

Return STRICT JSON with this exact shape:
{
  "title": "Short vivid episode title (4-9 words)",
  "coreThesis": "One crisp, non-generic sentence distilling the central insight or tension from the text.",
  "keyInsights": ["4 concrete, text-grounded insights (not generic platitudes)"],
  "blindSpots": ["2–3 sharp blind spots, counter-arguments, or unexplored tensions"],
  "followUpPrompts": ["2–3 thought-provoking follow-up reflection prompts tied to specific ideas in the text"],
  "turns": [
    { "speaker": "hostA", "delivery": "warm and curious", "text": "Substantive spoken dialogue turn (55-95 words)..." },
    { "speaker": "hostB", "delivery": "grounded, gently skeptical", "text": "Substantive co-host response challenging or deepening the point (55-95 words)..." }
  ]
}`;

  const mergeExternalSources = (
    webSources?: Array<{ title: string; url: string }>
  ): PodcastExternalSource[] | undefined => {
    const seen = new Set<string>();
    const merged: PodcastExternalSource[] = [];
    for (const a of externalArticles) {
      if (!seen.has(a.url)) {
        seen.add(a.url);
        merged.push({ title: a.title, url: a.url, kind: 'url' });
      }
    }
    for (const w of webSources || []) {
      if (w.url && /^https:\/\//i.test(w.url) && !seen.has(w.url) && merged.length < 10) {
        seen.add(w.url);
        merged.push({ title: w.title || w.url, url: w.url, kind: 'web-search' });
      }
    }
    return merged.length > 0 ? merged : undefined;
  };

  const extractJsonObject = (rawText: string): Record<string, unknown> | null => {
    try {
      const cleaned = rawText.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
      let parsed: unknown;
      try {
        parsed = JSON.parse(cleaned);
      } catch {
        const match = cleaned.match(/\{[\s\S]*\}/);
        if (!match) return null;
        parsed = JSON.parse(match[0]);
      }
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };

  const parseRawTurns = (rawTurns: unknown, idPrefix: string, maxCount = 32): PodcastTurn[] => {
    if (!Array.isArray(rawTurns)) return [];
    return rawTurns
      .slice(0, maxCount)
      .map((t, idx): PodcastTurn | null => {
        if (!t || typeof t !== 'object') return null;
        const rec = t as Record<string, unknown>;
        const text = cleanText(String(rec.text || ''), 1200);
        if (!text) return null;
        const speaker = resolveSpeakerRole(rec.speaker, isTwoHost, hostBName);
        const rawDelivery = typeof rec.delivery === 'string'
          ? rec.delivery
          : typeof rec.deliveryStyle === 'string'
            ? rec.deliveryStyle
            : '';
        const deliveryStyle = rawDelivery.trim().slice(0, 120) || undefined;
        return {
          id: `${idPrefix}-${idx}`,
          speaker,
          speakerName: speaker === 'hostB' ? hostBName : hostAName,
          text,
          ...(deliveryStyle ? { deliveryStyle } : {}),
        };
      })
      .filter((x): x is PodcastTurn => x !== null);
  };

  const parseEpisodeJson = (
    rawText: string,
    engineUsed: 'ai-gemini' | 'ai-local',
    webSources?: Array<{ title: string; url: string }>
  ): PodcastEpisode | null => {
    const obj = extractJsonObject(rawText);
    if (!obj) return null;
    const now = Date.now();
    const parsedTurns = parseRawTurns(obj.turns, `turn-${now}`, 32);
    const turns = enforceTwoHostBalance(parsedTurns, isTwoHost, hostAName, hostBName);
    if (turns.length < 2) return null;

    const toList = (val: unknown, fallback: string[]): string[] => {
      if (!Array.isArray(val)) return fallback;
      const list = val.map((v) => cleanText(String(v || ''), 280)).filter(Boolean);
      return list.length > 0 ? list.slice(0, 5) : fallback;
    };

    const sourceIds = [
      ...drafts.map((d) => d.id),
      ...books.map((b) => b.id),
    ];
    const sourceTitles = [
      ...drafts.map((d) => d.title || 'Untitled Draft'),
      ...books.map((b) => b.title),
    ];

    const externalSources = mergeExternalSources(webSources);

    const showNotes: PodcastShowNotes = {
      coreThesis: cleanText(String(obj.coreThesis || ''), 300) || turns[0].text,
      keyInsights: toList(obj.keyInsights, [turns[0].text]),
      blindSpots: toList(obj.blindSpots, [
        'What assumption in this reflection deserves a second look?',
      ]),
      followUpPrompts: toList(obj.followUpPrompts, [
        `Expand on the core tension raised in "${sourceTitles[0] || 'this episode'}".`,
      ]),
      ...(spoilerCapLabel ? { spoilerCapLabel } : {}),
      ...(groundingLabel ? { groundingLabel } : {}),
      ...(externalSources ? { externalSources } : {}),
    };

    return {
      id: `pod-${input.appOrigin}-${now}`,
      appOrigin: input.appOrigin,
      title:
        cleanText(String(obj.title || ''), 90) ||
        `${meta.shortLabel}: ${sourceTitles[0] || 'Personal Reflection'}`,
      format: input.format,
      length: input.length,
      sourceIds,
      sourceTitles,
      linkedHighlightIds: effectiveHighlights.map((h) => h.id),
      hostAVoice,
      hostBVoice,
      hostAName,
      hostBName,
      turns,
      showNotes,
      engineUsed,
      createdAt: now,
      updatedAt: now,
    };
  };

  // 1. BYOK Cloud Gemini (Quota-Smart Multi-Act Engine: 1 call for short/standard, 2 acts for deep)
  const cleanKey = input.apiKey?.trim();
  if (cleanKey) {
    const actCount = input.length === 'deep' ? 2 : 1;
    const act1Turns =
      input.length === 'deep' ? '10–12' : input.length === 'standard' ? '12–16' : '8–10';
    const act1MinWords =
      input.length === 'deep' ? 720 : input.length === 'standard' ? 740 : 400;
    const collectedWebSources: Array<{ title: string; url: string }> = [];

    const waitMs = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    const callActWithRateRetry = async (
      req: Parameters<typeof callGeminiProxyDetailed>[0],
      label: string
    ) => {
      const first = await callGeminiProxyDetailed(req);
      if (first.ok || first.status !== 429) return first;
      input.onProgress?.(`${label}: Gemini rate limit (429) — waiting 12s and retrying…`);
      await waitMs(12_000);
      return callGeminiProxyDetailed(req);
    };

    input.onProgress?.(
      actCount > 1
        ? `Act 1 of ${actCount}: Framing thesis, key insights & opening deep dive…`
        : 'Synthesizing insightful podcast script via Gemini…'
    );

    const act1Prompt =
      actCount === 1
        ? basePrompt
        : `You are writing ACT 1 of a 2-act "${meta.label}" deep-dive podcast episode (${turnTarget.label} total).

ACT 1 MISSION (OPENING, THESIS & FIRST HALF OF DEEP DIVE — DO NOT WRAP UP OR SAY GOODBYE YET!):
- Write ${act1Turns} rich, natural dialogue turns totaling AT LEAST ${act1MinWords} spoken words (each turn 65–100 words).
- Open with a vivid hook that names the concrete central puzzle or thesis of the source material, unpack specific chapters/passages, and connect the listener's chosen keywords and external context.
- End Act 1 on an intriguing bridge question that hands off smoothly into Act 2 (NO goodbye, NO "thanks for listening").
- No markdown asterisks, no stage directions like "[laughs]" or "(pause)", no robotic read-aloud.
${spoilerRule}${keywordRule}${externalRule}
${speakerRule}

Source Material (ground EVERY insight and turn in concrete details from this text):
${fullContextStr.slice(0, 18_000)}

Return STRICT JSON with this exact shape:
{
  "title": "Short vivid episode title (4-9 words)",
  "coreThesis": "One crisp, non-generic sentence distilling the central insight or tension.",
  "keyInsights": ["4 concrete, text-grounded insights covering the full episode arc"],
  "blindSpots": ["2–3 sharp blind spots, counter-arguments, or unexplored tensions"],
  "followUpPrompts": ["2–3 thought-provoking follow-up prompts tied to specific ideas in the text"],
  "turns": [
    { "speaker": "hostA", "text": "Opening hook turn (65-100 words)..." },
    { "speaker": "hostB", "text": "Engaged co-host response (65-100 words)..." }
  ]
}`;

    const act1Res = await callActWithRateRetry(
      {
        prompt: act1Prompt,
        systemInstruction,
        thinkingLevel: 'low',
        maxOutputTokens: 16_384,
        responseMimeType: 'application/json',
        enableWebSearch: useWebSearch,
        userApiKey: cleanKey,
      },
      'Act 1'
    );

    if (!act1Res.ok || !act1Res.data?.text) {
      throw new Error(
        act1Res.error ||
          'Gemini failed to generate the podcast script. Check your Gemini API key and permissions in Settings.'
      );
    }

    if (act1Res.data.webSearchSkipped) {
      input.onProgress?.(
        'Note: Live Google Search requires a paid Gemini tier — grounded in your book text & free auto-research instead.'
      );
    }

    if (act1Res.data.webSources) {
      collectedWebSources.push(...act1Res.data.webSources);
    }

    const ep = parseEpisodeJson(act1Res.data.text, 'ai-gemini', collectedWebSources);
    if (!ep) {
      throw new Error(
        'Gemini returned an unreadable script format instead of structured dialogue JSON. Please click Generate again.'
      );
    }

    // Run Act 2 for Deep (~10 min) OR whenever a Standard/Short single-call draft came back noticeably short
    const wordsAfterAct1 = countEpisodeWords(ep.turns);
    const needsContinuation =
      actCount === 2 || wordsAfterAct1 < Math.floor(turnTarget.minWords * 0.78);

    if (needsContinuation) {
      const targetMoreWords = Math.max(520, turnTarget.minWords - wordsAfterAct1);
      const turnsWanted = input.length === 'deep' ? '10–12' : '6–8';
      input.onProgress?.(
        `Act 2 of 2 (${wordsAfterAct1} words so far — writing ${targetMoreWords}+ more words of blind spots, research & synthesis)…`
      );
      // Polite 3.5s breather between calls to stay comfortably inside Free Tier RPM
      await waitMs(3_500);

      const lastTurns = ep.turns.slice(-3);
      const lastSpeaker = ep.turns[ep.turns.length - 1]?.speaker || 'hostB';
      const nextStarter = isTwoHost ? (lastSpeaker === 'hostA' ? 'hostB' : 'hostA') : 'hostA';
      const nextStarterName = nextStarter === 'hostB' ? hostBName : hostAName;

      const continuationPrompt = `You are writing ACT 2 (Final Act) for the ongoing podcast episode "${ep.title}".

EPISODE ARC ESTABLISHED SO FAR:
- Core Thesis: ${ep.showNotes.coreThesis}
- Key Insights: ${ep.showNotes.keyInsights.join(' | ')}
- Blind Spots to probe deeply: ${ep.showNotes.blindSpots.join(' | ')}
- Spoken words written so far: ${wordsAfterAct1} words (finish at ${turnTarget.minWords}+ words total).

EXACT LAST 3 TURNS (CONTINUE DIRECTLY FROM THIS MOMENT — DO NOT RE-INTRODUCE THE SHOW OR SAY "WELCOME BACK"!):
${lastTurns.map((t) => `${t.speakerName} (${t.speaker}): ${t.text}`).join('\n')}

ACT 2 REQUIREMENTS:
- Start immediately with "${nextStarter}" (${nextStarterName}) reacting naturally to the last line above.
- Write ${turnsWanted} substantive spoken turns totaling AT LEAST ${targetMoreWords} words (each turn 65–100 words).
- Probe the sharpest blind spots, real-world counter-examples, external research, and reader highlights, then land a memorable, unhurried closing takeaway.
- No markdown asterisks, no stage directions like "[laughs]".
${spoilerRule}${keywordRule}${externalRule}
${speakerRule}

Reference Source Material:
${fullContextStr.slice(0, 14_000)}

Return STRICT JSON with ONLY this shape:
{
  "turns": [
    { "speaker": "${nextStarter}", "text": "Seamless continuation turn (65-100 words)..." }
  ]
}`;

      const act2Res = await callActWithRateRetry(
        {
          prompt: continuationPrompt,
          systemInstruction,
          thinkingLevel: 'low',
          maxOutputTokens: 16_384,
          responseMimeType: 'application/json',
          userApiKey: cleanKey,
        },
        'Act 2'
      );

      if (act2Res.ok && act2Res.data?.text) {
        const obj = extractJsonObject(act2Res.data.text);
        const addedTurns = parseRawTurns(obj?.turns, `turn-${ep.createdAt}-a2`, 16);
        if (addedTurns.length >= 2) {
          ep.turns = enforceTwoHostBalance(
            [...ep.turns, ...addedTurns],
            isTwoHost,
            hostAName,
            hostBName
          );
        }
      }
      // If Act 2 hit quota even after retry, keep Act 1 cleanly rather than discarding the episode
    }

    const mergedSources = mergeExternalSources(collectedWebSources);
    if (mergedSources) {
      ep.showNotes.externalSources = mergedSources;
    }
    return ep;
  }

  // 2. Chrome On-Device Built-in AI (window.LanguageModel / window.ai.languageModel)
  if (typeof window !== 'undefined') {
    try {
      const win = window as unknown as {
        LanguageModel?: {
          availability?: () => Promise<string>;
          create?: (opts?: Record<string, unknown>) => Promise<{ prompt: (q: string) => Promise<string>; destroy?: () => void }>;
        };
        ai?: {
          languageModel?: {
            create?: (opts?: Record<string, unknown>) => Promise<{ prompt: (q: string) => Promise<string>; destroy?: () => void }>;
          };
        };
      };
      if (win.LanguageModel?.create) {
        const avail = win.LanguageModel.availability ? await win.LanguageModel.availability() : 'available';
        if (avail === 'available' || avail === 'readily') {
          const session = await win.LanguageModel.create();
          try {
            const raw = await session.prompt(basePrompt);
            const ep = parseEpisodeJson(raw, 'ai-local');
            if (ep) return ep;
          } finally {
            session.destroy?.();
          }
        }
      } else if (win.ai?.languageModel?.create) {
        const session = await win.ai.languageModel.create();
        try {
          const raw = await session.prompt(basePrompt);
          const ep = parseEpisodeJson(raw, 'ai-local');
          if (ep) return ep;
        } finally {
          session.destroy?.();
        }
      }
    } catch {
      // Fall through silently to offline heuristic synthesizer
    }
  }

  // 3. Offline Heuristic Podcast Synthesizer (grounded in extracted book prose + drafts + highlights)
  return buildHeuristicPodcastEpisode({
    ...input,
    drafts,
    books,
    bookContexts,
    highlights: effectiveHighlights,
    twoHostOverride: isTwoHost,
    hostAName,
    hostBName,
    hostAVoice,
    hostBVoice,
    spoilerCapLabel,
    groundingLabel,
  });
}

function buildHeuristicPodcastEpisode(
  params: PodcastGenerationInput & {
    drafts: Array<{ id: string; title: string; content: string }>;
    books: Book[];
    bookContexts?: ExtractedBookContext[];
    highlights: BookHighlight[];
    twoHostOverride?: boolean;
    hostAName: string;
    hostBName: string;
    hostAVoice: string;
    hostBVoice: string;
    spoilerCapLabel?: string;
    groundingLabel?: string;
  }
): PodcastEpisode {
  const now = Date.now();
  const meta = FORMAT_META[params.format];
  const targetCount = LENGTH_TURN_TARGETS[params.length].min;
  const primaryTitle =
    params.drafts[0]?.title?.trim() ||
    params.books[0]?.title?.trim() ||
    'Your Reflection';
  const secondaryTitles = [
    ...params.drafts.slice(1).map((d) => d.title || 'Draft'),
    ...params.books.slice(1).map((b) => b.title),
  ];

  const draftSentences = params.drafts.flatMap((d) => extractSentences(d.content, 5));
  const bookProseSentences = (params.bookContexts || [])
    .filter((c) => c.grounded && c.text)
    .flatMap((c) => extractSentences(c.text, 6));
  const quoteSnippets = [
    ...params.highlights.map((h) => cleanText(h.text, 180)),
    ...bookProseSentences,
    ...params.books.flatMap((b) => (b.recentQuotes || []).map((q) => cleanText(q.text, 180))),
  ].filter(Boolean);

  const keyPoint1 =
    draftSentences[0] ||
    quoteSnippets[0] ||
    `You are circling a central question inside "${primaryTitle}" that rewards slowing down and naming clearly.`;
  const keyPoint2 =
    draftSentences[1] ||
    quoteSnippets[1] ||
    `Looking closely at the structure of "${primaryTitle}", there is a quiet tension between what you observe and what you want to practice next.`;
  const keyPoint3 =
    quoteSnippets[0] ||
    draftSentences[2] ||
    `Returning to your own words out loud reveals rhythms and unspoken assumptions that silent reading often hides.`;

  const isTwoHost =
    typeof params.twoHostOverride === 'boolean' ? params.twoHostOverride : meta.twoHost;
  const rawTurns: Array<{ speaker: 'hostA' | 'hostB'; text: string }> = [];
  const pushTurn = (speaker: 'hostA' | 'hostB', text: string) => {
    rawTurns.push({ speaker: isTwoHost ? speaker : 'hostA', text: cleanText(text, 650) });
  };

  if (params.format === 'previously-on') {
    const book = params.books[0];
    const pct = Math.round((book?.progress || 0) * 100);
    pushTurn(
      'hostA',
      `Welcome back to "${primaryTitle}". Before you turn the next page, let us do a calm, spoiler-free catch-up grounded strictly in where you left off at ${pct} percent.`
    );
    pushTurn('hostB', `So far, one of the most resonant threads you marked is this: ${keyPoint1}`);
    if (quoteSnippets[1]) {
      pushTurn('hostA', `You also paused on a second passage worth keeping fresh in mind: ${quoteSnippets[1]}`);
    } else {
      pushTurn('hostA', `Keep your eye on how the ideas connect as you resume: ${keyPoint2}`);
    }
    pushTurn(
      'hostB',
      `Notice what questions are still open at this point in the book. You do not need to remember every detail—just carry the main thread forward.`
    );
    pushTurn(
      'hostA',
      `As you read the next few pages, watch for one sentence that either deepens or challenges what you have already highlighted.`
    );
    pushTurn(
      'hostB',
      `Whenever you are ready, open the book and step right back into "${primaryTitle}".`
    );
  } else if (params.format === 'socratic') {
    pushTurn(
      'hostA',
      `Today we are putting "${primaryTitle}" through a friendly Socratic critique. Let us start with your core claim: ${keyPoint1}`
    );
    pushTurn(
      'hostB',
      `That is a strong starting point, and I can see why it matters. Still, let me push gently: what happens if the opposite is also partly true?`
    );
    pushTurn(
      'hostA',
      `Fair challenge. Another line in the draft points in a deeper direction: ${keyPoint2}`
    );
    pushTurn(
      'hostB',
      `Yes—and that is where the real essay lives. Instead of smoothing over that tension, what if you made the tension the centerpiece?`
    );
    pushTurn(
      'hostA',
      `Connecting it with ${quoteSnippets[0] ? `the highlighted passage "${quoteSnippets[0]}"` : 'a concrete lived example'} would ground the argument immediately.`
    );
    pushTurn(
      'hostB',
      `Here is the question to take back to your desk: if a skeptical friend read "${primaryTitle}", which single sentence would they ask you to prove?`
    );
  } else if (params.format === 'solo-essay') {
    pushTurn(
      'hostA',
      `Take a breath and listen to your own thinking in "${primaryTitle}" spoken aloud. When ideas move from the screen to the ear, their real shape comes into focus.`
    );
    pushTurn('hostA', `At the heart of this piece is a clear observation: ${keyPoint1}`);
    pushTurn('hostA', `Building on that thread, another important layer emerges: ${keyPoint2}`);
    if (quoteSnippets[0]) {
      pushTurn('hostA', `That echoes a passage you saved earlier: ${quoteSnippets[0]}`);
    }
    pushTurn(
      'hostA',
      `Pause for a moment on what remains unsaid. Often the most honest paragraph in a reflection is the one we write right after listening back.`
    );
    pushTurn(
      'hostA',
      `Carry one concrete question into your next writing session, and let "${primaryTitle}" keep evolving.`
    );
  } else {
    // deep-dive or book-club (two hosts)
    const scopeLabel =
      secondaryTitles.length > 0
        ? `"${primaryTitle}" alongside ${secondaryTitles.slice(0, 2).map((t) => `"${t}"`).join(' and ')}`
        : `"${primaryTitle}"`;
    pushTurn(
      'hostA',
      `Welcome in! Today we are unpacking ${scopeLabel}, pulling out the sharpest insights and the blind spots hiding between the lines.`
    );
    pushTurn(
      'hostB',
      `What jumped out at me immediately was this core thread: ${keyPoint1} It sets the tone for everything else.`
    );
    pushTurn(
      'hostA',
      `Right, and when you pair that with the next observation—${keyPoint2}—you start seeing a bigger pattern emerge.`
    );
    pushTurn(
      'hostB',
      `Exactly. ${quoteSnippets[0] ? `Look at this passage that was saved: "${quoteSnippets[0]}" That reinforces the same instinct from a fresh angle.` : 'What makes this compelling is how personal and grounded the voice already feels.'}`
    );
    pushTurn(
      'hostA',
      `If we had to name one blind spot worth exploring next, it would be testing where this idea breaks down in everyday practice.`
    );
    pushTurn(
      'hostB',
      `Love that. Start a quick follow-up draft capturing one real-world counterexample or next experiment—that will take "${primaryTitle}" to another level.`
    );
  }

  // Pad gently if user requested Standard or Deep length offline
  const extraPrompts = [
    `Let us zoom in on the practical side: what changes this week if you actually live by the core thesis of "${primaryTitle}"?`,
    `That is the bridge between reading and craft—turning a resonant paragraph into a small, repeatable habit.`,
    `Notice also how the pacing shifts when you read the sentences aloud; shorter lines land with real weight.`,
    `And when you revisit this episode a month from now, you will be able to hear how your thinking evolved.`,
    `One more angle to keep in your pocket: compare what surprised you most here with what you believed six months ago.`,
    `That contrast is usually where your most original voice lives.`,
  ];
  let extraIdx = 0;
  while (rawTurns.length < targetCount && extraIdx < extraPrompts.length) {
    const nextSpeaker: 'hostA' | 'hostB' = rawTurns.length % 2 === 0 ? 'hostA' : 'hostB';
    pushTurn(nextSpeaker, extraPrompts[extraIdx]);
    extraIdx++;
  }

  const turns: PodcastTurn[] = rawTurns.map((t, idx) => ({
    id: `turn-${now}-${idx}`,
    speaker: t.speaker,
    speakerName: t.speaker === 'hostB' ? params.hostBName : params.hostAName,
    text: t.text,
  }));

  const showNotes: PodcastShowNotes = {
    coreThesis: keyPoint1,
    keyInsights: [keyPoint1, keyPoint2, keyPoint3].filter(
      (v, i, arr) => v && arr.indexOf(v) === i
    ),
    blindSpots: [
      `Where might the central claim in "${primaryTitle}" meet friction in real life?`,
      'What concrete story or counterexample would make this insight unmistakable?',
    ],
    followUpPrompts: [
      `Write 3 paragraphs exploring the biggest tension or counterexample in [[${primaryTitle}]].`,
      `Distill [[${primaryTitle}]] into one small experiment you can test over the next 48 hours.`,
      `Connect [[${primaryTitle}]] to another book or note in your vault that approaches this differently.`,
    ],
    ...(params.spoilerCapLabel ? { spoilerCapLabel: params.spoilerCapLabel } : {}),
    ...(params.groundingLabel ? { groundingLabel: params.groundingLabel } : {}),
  };

  const titlePrefix =
    params.format === 'previously-on'
      ? 'Previously On'
      : params.format === 'book-club'
      ? 'Book Club'
      : params.format === 'socratic'
      ? 'Socratic Critique'
      : params.format === 'solo-essay'
      ? 'Audio Essay'
      : 'Deep Dive';

  return {
    id: `pod-${params.appOrigin}-${now}`,
    appOrigin: params.appOrigin,
    title: `${titlePrefix}: ${cleanText(primaryTitle, 58)}`,
    format: params.format,
    length: params.length,
    sourceIds: [...params.drafts.map((d) => d.id), ...params.books.map((b) => b.id)],
    sourceTitles: [
      ...params.drafts.map((d) => d.title || 'Untitled Draft'),
      ...params.books.map((b) => b.title),
    ],
    linkedHighlightIds: params.highlights.map((h) => h.id),
    hostAVoice: params.hostAVoice,
    hostBVoice: params.hostBVoice,
    hostAName: params.hostAName,
    hostBName: params.hostBName,
    turns,
    showNotes,
    engineUsed: 'heuristic',
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Generates an Obsidian-ready Markdown export of a Podcast Episode's show notes & transcript.
 */
export function buildPodcastMarkdownExport(episode: PodcastEpisode): {
  filename: string;
  markdown: string;
} {
  const now = new Date(episode.createdAt || Date.now());
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const dateStr = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const slug = episode.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);

  const fmtTime = (sec?: number) => {
    if (typeof sec !== 'number' || !Number.isFinite(sec)) return '';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return ` [${pad2(m)}:${pad2(s)}]`;
  };

  const lines: string[] = [
    '---',
    `title: "${episode.title.replace(/"/g, '\\"')}"`,
    `app: ${episode.appOrigin}`,
    `format: ${episode.format}`,
    `created: ${dateStr}`,
    `tags: [${episode.appOrigin}, podcast, audio-reflection]`,
    '---',
    '',
    `# ${episode.title}`,
    '',
  ];

  if (episode.showNotes.spoilerCapLabel) {
    lines.push(`> [!NOTE] ${episode.showNotes.spoilerCapLabel}`, '');
  }
  if (episode.showNotes.groundingLabel) {
    lines.push(`> [!INFO] ${episode.showNotes.groundingLabel}`, '');
  }

  lines.push(
    '## Core Thesis',
    `> ${episode.showNotes.coreThesis}`,
    '',
    '## Key Insights',
    ...episode.showNotes.keyInsights.map((i) => `- ${i}`),
    '',
    '## Blind Spots & Tensions',
    ...episode.showNotes.blindSpots.map((b) => `- ${b}`),
    '',
    '## Follow-Up Prompts',
    ...episode.showNotes.followUpPrompts.map((p) => `- ${p}`),
    ''
  );

  if (episode.showNotes.externalSources && episode.showNotes.externalSources.length > 0) {
    lines.push(
      '## Sources & Research',
      ...episode.showNotes.externalSources.map(
        (s) => `- [${s.title}](${s.url}) (${s.kind === 'web-search' ? 'Web Research' : 'External Article'})`
      ),
      ''
    );
  }

  lines.push('## Transcript', '');

  for (const turn of episode.turns) {
    const readableText = turn.text
      .replace(/<(?:short pause|pause|long pause|breath|laugh|chuckle|sigh|gasp|cough|hmm)>/gi, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
    lines.push(`**${turn.speakerName}**${fmtTime(turn.startTime)}: ${readableText}`, '');
  }

  return {
    filename: `${episode.appOrigin}-podcast-${slug || 'episode'}-${dateStr}.md`,
    markdown: lines.join('\n'),
  };
}

/**
 * Merges local and remote podcast episode lists using LWW updatedAt + deletion tombstones.
 */
export function mergePodcastLists(
  local: PodcastEpisode[],
  remote: PodcastEpisode[] | undefined,
  deletedIds: Record<string, number> = {}
): PodcastEpisode[] {
  const map = new Map<string, PodcastEpisode>();
  for (const ep of [...(remote || []), ...local]) {
    const delTs = deletedIds[ep.id] || 0;
    const epTs = ep.updatedAt || ep.createdAt || 0;
    if (delTs > epTs) continue;
    const prev = map.get(ep.id);
    if (!prev || epTs >= (prev.updatedAt || prev.createdAt || 0)) {
      map.set(ep.id, {
        ...ep,
        // Preserve local audio flag and cloud audio availability across devices
        hasLocalAudio: prev?.hasLocalAudio || ep.hasLocalAudio || false,
        cloudAudioSynced: Boolean(prev?.cloudAudioSynced || ep.cloudAudioSynced),
        cloudAudioSyncedAt:
          Math.max(prev?.cloudAudioSyncedAt || 0, ep.cloudAudioSyncedAt || 0) || undefined,
      });
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0)
  );
}

/** Helper to map Solis WritingEntry records into compact selectable drafts */
export function toSelectableDrafts(entries: WritingEntry[]) {
  return entries.map((e) => ({
    id: e.id,
    title: e.title || 'Untitled Reflection',
    content: e.content || '',
    dateKey: e.dateKey,
  }));
}
