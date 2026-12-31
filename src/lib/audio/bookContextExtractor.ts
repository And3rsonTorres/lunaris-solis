import { Book } from '@/types/book';
import { getBookBlob, getSettings, getTranscript, saveBookContent } from '@/lib/storage/idb';
import { parseEpub } from '@/lib/parsers/epubParser';

export type BookContextScope = 'up-to-progress' | 'recent-section' | 'full-book';

export type BookLocalStatus = 'ready' | 'metadata-only' | 'audio-no-transcript';

export interface BookAvailabilityInfo {
  bookId: string;
  status: BookLocalStatus;
  detail: string;
}

export interface ExternalArticleContext {
  id: string;
  title: string;
  url: string;
  text: string;
  charCount: number;
}

export interface ExtractedBookContext {
  bookId: string;
  bookTitle: string;
  scope: BookContextScope;
  scopeLabel: string;
  text: string;
  charCount: number;
  /** True when real book prose/transcript was extracted from IndexedDB rather than metadata-only */
  grounded: boolean;
}

function htmlToCleanProse(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|blockquote|br)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&rsquo;|&lsquo;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * Evenly samples up to `maxSections` items across a contiguous slice so the model gets
 * coherent beginning-middle-end coverage of the user's selected scope rather than random snippets.
 */
function pickEvenly<T>(items: T[], maxSections: number): T[] {
  if (items.length <= maxSections) return items;
  if (maxSections <= 1) return [items[items.length - 1]];
  const out: T[] = [];
  const step = (items.length - 1) / (maxSections - 1);
  const seen = new Set<number>();
  for (let i = 0; i < maxSections; i++) {
    const idx = Math.round(i * step);
    if (!seen.has(idx)) {
      seen.add(idx);
      out.push(items[idx]);
    }
  }
  return out;
}

function resolveEpubCapIndex(book: Book, totalChapters: number): number {
  if (book.currentCfi) {
    const m = book.currentCfi.match(/ch:(\d+)/i);
    if (m) {
      const idx = Number(m[1]);
      if (Number.isFinite(idx) && idx >= 0) {
        return Math.min(totalChapters - 1, idx);
      }
    }
  }
  if (book.currentPage && book.currentPage > 0) {
    return Math.min(totalChapters - 1, Math.max(0, book.currentPage - 1));
  }
  if (book.progress && book.progress > 0) {
    return Math.min(totalChapters - 1, Math.max(0, Math.floor(book.progress * totalChapters)));
  }
  // If unread (0%), default to the opening 3 chapters so the briefing introduces the book meaningfully
  return Math.min(totalChapters - 1, 2);
}

/**
 * Extracts real, deterministic prose from a book stored in IndexedDB (EPUB, PDF, Markdown/TXT,
 * or Audiobook transcript) scoped strictly to the reader's progress or chosen focus window.
 */
export async function extractBookContextForPodcast(
  book: Book,
  scope: BookContextScope = 'up-to-progress',
  maxChars = 11_000
): Promise<ExtractedBookContext> {
  const pct = Math.round(Math.min(1, Math.max(0, book.progress || 0)) * 100);

  // 1. AUDIOBOOK: extract from saved synced transcript
  if (book.format === 'audio') {
    try {
      const transcript = await getTranscript(book.id);
      if (transcript?.cues && transcript.cues.length > 0) {
        const capSec =
          scope === 'full-book'
            ? Infinity
            : typeof book.currentPage === 'number' && book.currentPage > 0
              ? book.currentPage
              : book.progress > 0 && transcript.cues.length > 0
                ? (transcript.cues[transcript.cues.length - 1].endTime || 0) * book.progress
                : Infinity;

        let scoped = transcript.cues.filter((s) => (s.startTime || 0) <= capSec);
        if (scoped.length === 0) scoped = transcript.cues.slice(0, 60);
        if (scope === 'recent-section' && scoped.length > 45) {
          scoped = scoped.slice(-45);
        }

        const joined = scoped
          .map((s) => (s.speaker ? `${s.speaker}: ${s.text}` : s.text))
          .join(' ')
          .slice(0, maxChars);

        if (joined.length >= 120) {
          return {
            bookId: book.id,
            bookTitle: book.title,
            scope,
            scopeLabel:
              scope === 'full-book'
                ? 'Full audiobook transcript'
                : scope === 'recent-section'
                  ? `Recent audio section (${pct}%)`
                  : `Audio transcript up to ${pct}%`,
            text: joined,
            charCount: joined.length,
            grounded: true,
          };
        }
      }
    } catch {
      // Fall through to metadata fallback
    }
  }

  // 2. EPUB: parse spine chapters from IndexedDB blob
  if (book.format === 'epub') {
    try {
      const blob = await getBookBlob(book.id, 'application/epub+zip');
      if (blob) {
        const parsed = await parseEpub(blob);
        const substantive = parsed.chapters
          .map((ch, idx) => ({
            idx,
            title: ch.title?.trim() || `Chapter ${idx + 1}`,
            prose: htmlToCleanProse(ch.htmlContent || ''),
          }))
          .filter((ch) => ch.prose.length >= 180);

        if (substantive.length > 0) {
          const capIdx =
            scope === 'full-book'
              ? substantive.length - 1
              : resolveEpubCapIndex(book, substantive.length);

          let selectedSlice =
            scope === 'full-book'
              ? substantive
              : scope === 'recent-section'
                ? substantive.slice(Math.max(0, capIdx - 2), capIdx + 1)
                : substantive.slice(0, capIdx + 1);

          if (selectedSlice.length === 0) selectedSlice = substantive.slice(0, 2);

          const sampled = pickEvenly(selectedSlice, 6);
          const perChapterBudget = Math.max(900, Math.floor(maxChars / sampled.length));
          const sections = sampled.map((ch) => {
            const excerpt =
              ch.prose.length > perChapterBudget
                ? `${ch.prose.slice(0, perChapterBudget).trimEnd()}…`
                : ch.prose;
            return `[${ch.title}]\n${excerpt}`;
          });
          const text = sections.join('\n\n').slice(0, maxChars);

          const firstLabel = sampled[0].title;
          const lastLabel = sampled[sampled.length - 1].title;
          const scopeLabel =
            scope === 'full-book'
              ? `Full book (${sampled.length} chapters sampled)`
              : scope === 'recent-section'
                ? `Recent chapters (${firstLabel} → ${lastLabel})`
                : `Ch. 1–${capIdx + 1} (${pct}% read)`;

          return {
            bookId: book.id,
            bookTitle: book.title,
            scope,
            scopeLabel,
            text,
            charCount: text.length,
            grounded: true,
          };
        }
      }
    } catch {
      // Fall through cleanly
    }
  }

  // 3. PDF: extract real text from pages in the chosen scope via pdfjs-dist
  if (book.format === 'pdf' && typeof window !== 'undefined') {
    try {
      const blob = await getBookBlob(book.id, 'application/pdf');
      if (blob) {
        const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
        pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
        const data = new Uint8Array(await blob.arrayBuffer());
        const loadingTask = pdfjsLib.getDocument({ data });
        const doc = await loadingTask.promise;
        try {
          const totalPages = doc.numPages || 1;
          const currentPage =
            book.currentPage && book.currentPage > 0
              ? Math.min(totalPages, book.currentPage)
              : book.progress > 0
                ? Math.min(totalPages, Math.max(1, Math.round(book.progress * totalPages)))
                : Math.min(totalPages, 10);

          const startPage =
            scope === 'recent-section' ? Math.max(1, currentPage - 8) : 1;
          const endPage = scope === 'full-book' ? totalPages : currentPage;

          const pageNums: number[] = [];
          for (let p = startPage; p <= endPage; p++) pageNums.push(p);
          const sampledPages = pickEvenly(pageNums, 10);

          const pageBlocks: string[] = [];
          let used = 0;
          for (const pageNum of sampledPages) {
            if (used >= maxChars) break;
            const page = await doc.getPage(pageNum);
            const content = await page.getTextContent();
            const pageText = (content.items as Array<{ str?: string }>)
              .map((item) => item.str || '')
              .join(' ')
              .replace(/\s+/g, ' ')
              .trim();
            if (pageText.length < 80) continue;
            const slice = pageText.slice(0, Math.min(1400, maxChars - used));
            pageBlocks.push(`[Page ${pageNum}]\n${slice}`);
            used += slice.length;
          }

          const text = pageBlocks.join('\n\n').slice(0, maxChars);
          if (text.length >= 120) {
            return {
              bookId: book.id,
              bookTitle: book.title,
              scope,
              scopeLabel:
                scope === 'full-book'
                  ? `Full PDF (${sampledPages.length} pages sampled)`
                  : scope === 'recent-section'
                    ? `PDF Pages ${startPage}–${endPage}`
                    : `PDF Pages 1–${endPage} (${pct}% read)`,
              text,
              charCount: text.length,
              grounded: true,
            };
          }
        } finally {
          await loadingTask.destroy().catch(() => {});
        }
      }
    } catch {
      // Fall through cleanly
    }
  }

  // 4. Markdown / TXT books
  if (book.format === 'markdown' || book.format === 'txt') {
    try {
      const blob = await getBookBlob(book.id, 'text/plain');
      if (blob) {
        const full = (await blob.text()).trim();
        if (full.length >= 120) {
          const capChar =
            scope === 'full-book'
              ? full.length
              : book.progress > 0
                ? Math.max(1500, Math.floor(full.length * book.progress))
                : Math.min(full.length, maxChars);
          const startChar =
            scope === 'recent-section' ? Math.max(0, capChar - maxChars) : 0;
          const text = full.slice(startChar, capChar).slice(0, maxChars);
          return {
            bookId: book.id,
            bookTitle: book.title,
            scope,
            scopeLabel:
              scope === 'full-book'
                ? 'Full text'
                : scope === 'recent-section'
                  ? `Recent passage (${pct}%)`
                  : `Read up to ${pct}%`,
            text,
            charCount: text.length,
            grounded: true,
          };
        }
      }
    } catch {
      // Fall through cleanly
    }
  }

  // Fallback when binary is cloud-only (not yet downloaded) or unreadable
  const fallbackParts: string[] = [];
  if (book.summary?.trim()) fallbackParts.push(book.summary.trim());
  if (book.keyTakeaways?.length) fallbackParts.push(book.keyTakeaways.join(' '));
  const fallbackText = fallbackParts.join('\n\n').slice(0, maxChars);

  return {
    bookId: book.id,
    bookTitle: book.title,
    scope,
    scopeLabel: 'Metadata & highlights (book file not cached locally)',
    text: fallbackText,
    charCount: fallbackText.length,
    grounded: false,
  };
}

/**
 * Fast IndexedDB check to detect whether a book has real extractable prose/transcript
 * on this device or is currently metadata-only.
 */
export async function checkBookLocalAvailability(book: Book): Promise<BookAvailabilityInfo> {
  try {
    if (book.format === 'audio') {
      const transcript = await getTranscript(book.id);
      if (transcript?.cues && transcript.cues.length > 0) {
        return {
          bookId: book.id,
          status: 'ready',
          detail: `Transcript in DB (${transcript.cues.length} cues)`,
        };
      }
      const blob = await getBookBlob(book.id, book.mimeType || 'audio/mpeg');
      return {
        bookId: book.id,
        status: 'audio-no-transcript',
        detail: blob
          ? 'Audio file in DB, but no transcript yet'
          : 'Metadata only (no local audio or transcript)',
      };
    }

    const mime =
      book.mimeType ||
      (book.format === 'epub'
        ? 'application/epub+zip'
        : book.format === 'pdf'
          ? 'application/pdf'
          : 'text/plain');
    const blob = await getBookBlob(book.id, mime);
    if (blob && blob.size > 0) {
      return {
        bookId: book.id,
        status: 'ready',
        detail: `Full text in local DB (${(blob.size / (1024 * 1024)).toFixed(1)} MB)`,
      };
    }
  } catch {
    // Fall through to metadata-only
  }

  return {
    bookId: book.id,
    status: 'metadata-only',
    detail:
      book.cloudSyncStatus === 'synced'
        ? 'Metadata only on this device · available in Turso DB'
        : 'Metadata only · attach local file to unlock full-book context',
  };
}

export async function checkBooksLocalAvailability(
  books: Book[]
): Promise<Record<string, BookAvailabilityInfo>> {
  const entries = await Promise.all(
    books.map(async (b) => [b.id, await checkBookLocalAvailability(b)] as const)
  );
  return Object.fromEntries(entries);
}

/**
 * Hydrates a metadata-only book into local IndexedDB from a user-selected file.
 */
export async function hydrateBookFromLocalFile(bookId: string, file: File): Promise<void> {
  if (!file || file.size === 0) {
    throw new Error('Selected file is empty.');
  }
  await saveBookContent(bookId, file);
}

/**
 * Hydrates a metadata-only book into local IndexedDB by pulling and decrypting
 * its encrypted chunks from the user's configured Turso database.
 */
export async function hydrateBookFromTurso(
  bookId: string,
  onProgress?: (percent: number) => void
): Promise<{ ok: boolean; error?: string }> {
  const settings = await getSettings();
  if (!settings.tursoUrl?.trim() || !settings.tursoAuthToken?.trim() || !settings.encryptionPassphrase?.trim()) {
    return {
      ok: false,
      error: 'Turso DB sync is not configured in Settings. Attach the local book file instead.',
    };
  }

  try {
    const { getTursoClient, downloadEncryptedBookFromTurso } = await import('@/lib/turso/tursoClient');
    const client = getTursoClient(settings.tursoUrl, settings.tursoAuthToken);
    const downloaded = await downloadEncryptedBookFromTurso(
      client,
      bookId,
      settings.encryptionPassphrase,
      onProgress
    );
    if (!downloaded || downloaded.size === 0) {
      return {
        ok: false,
        error: 'Book binary was not found in Turso DB. Attach the local file from your device.',
      };
    }
    await saveBookContent(bookId, downloaded);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to pull book from Turso DB.',
    };
  }
}

/**
 * Fetches and extracts clean readable prose from a public HTTPS article/essay/review URL
 * via the SSRF-hardened /api/rss?mode=article proxy.
 */
export async function fetchExternalArticleForPodcast(
  rawUrl: string,
  maxChars = 6_000
): Promise<ExternalArticleContext> {
  const trimmed = rawUrl.trim();
  if (!/^https:\/\//i.test(trimmed)) {
    throw new Error('Only public HTTPS URLs are allowed for external podcast sources.');
  }

  const res = await fetch('/api/rss', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'article', url: trimmed }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Failed to fetch external source (HTTP ${res.status}).`);
  }

  const text = String(data?.text || '').trim().slice(0, maxChars);
  if (text.length < 100) {
    throw new Error('That page did not contain enough readable article text (it may require login or JS).');
  }

  let fallbackTitle = trimmed;
  try {
    fallbackTitle = new URL(trimmed).hostname.replace(/^www\./, '');
  } catch {
    // ignore
  }
  const title = String(data?.title || fallbackTitle).trim().slice(0, 120);

  return {
    id: `ext-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title,
    url: trimmed,
    text,
    charCount: text.length,
  };
}

export interface BookKeywordCandidate {
  term: string;
  source: 'title' | 'book' | 'custom';
}

const KEYWORD_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'your', 'about', 'how', 'why', 'what',
  'when', 'where', 'which', 'their', 'there', 'these', 'those', 'have', 'been', 'were', 'will', 'would',
  'could', 'should', 'other', 'some', 'such', 'only', 'also', 'more', 'most', 'very', 'just', 'like',
  'than', 'then', 'them', 'they', 'over', 'under', 'after', 'before', 'between', 'through', 'during',
  'without', 'within', 'chapter', 'part', 'book', 'edition', 'volume', 'guide', 'introduction', 'preface',
  'epub', 'pdf', 'txt', 'complete', 'unabridged', 'novel', 'story', 'history', 'series', 'author',
  'unknown', 'page', 'pages', 'copyright', 'press', 'published', 'first', 'second', 'third', 'being',
  'make', 'made', 'many', 'much', 'even', 'back', 'still', 'well', 'here', 'every', 'because', 'while',
  'people', 'things', 'thing', 'world', 'time', 'years', 'year', 'said', 'says', 'think', 'know', 'want',
]);

/**
 * Extracts selectable podcast focus keywords from the book's NAME (title + author)
 * as well as top salient concepts from extracted DB prose, tags, and highlights.
 */
export function extractBookKeywords(
  book: Book,
  extractedText?: string,
  highlightTexts?: string[]
): BookKeywordCandidate[] {
  const results: BookKeywordCandidate[] = [];
  const seen = new Set<string>();

  const pushTerm = (raw: string, source: 'title' | 'book') => {
    const cleaned = raw
      .replace(/\.(epub|pdf|md|txt|mp3|m4b)$/i, '')
      .replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length < 3 || cleaned.length > 42) return;
    const lower = cleaned.toLowerCase();
    if (KEYWORD_STOPWORDS.has(lower) || /^\d+$/.test(lower)) return;
    if (seen.has(lower)) return;
    seen.add(lower);
    results.push({ term: cleaned, source });
  };

  // 1. Keywords directly from Book Name (main title, subtitle segments, & meaningful individual words)
  const cleanTitle = (book.title || '')
    .replace(/\.(epub|pdf|md|txt|mp3|m4b)$/i, '')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .trim();
  if (cleanTitle) {
    const titleSegments = cleanTitle.split(/[:—–\-|]/).map((s) => s.trim()).filter(Boolean);
    if (titleSegments[0] && titleSegments[0].length <= 42) {
      pushTerm(titleSegments[0], 'title');
    }
    const titleWords = cleanTitle
      .split(/[^a-zA-Z0-9'-]+/)
      .filter((w) => w.length >= 3 && !KEYWORD_STOPWORDS.has(w.toLowerCase()));
    // Add adjacent meaningful 2-word title bigrams first, then individual title words
    for (let i = 0; i < titleWords.length - 1 && results.length < 6; i++) {
      pushTerm(`${titleWords[i]} ${titleWords[i + 1]}`, 'title');
    }
    for (const w of titleWords) {
      if (results.length >= 9) break;
      pushTerm(w, 'title');
    }
  }

  if (book.author && book.author.trim() && !/unknown/i.test(book.author)) {
    pushTerm(book.author.trim(), 'title');
  }

  // 2. Book tags & summary / extracted prose / highlights frequency concepts
  for (const tag of book.tags || []) {
    pushTerm(tag.replace(/^#/, ''), 'book');
  }

  const corpus = [
    extractedText || '',
    book.summary || '',
    ...(book.keyTakeaways || []),
    ...(highlightTexts || []).slice(0, 12),
  ]
    .join('\n')
    .slice(0, 16_000);

  if (corpus.trim().length >= 80) {
    // Score frequent domain words + capitalized multi-word concepts from the actual book prose
    const counts = new Map<string, { display: string; score: number }>();

    // Capitalized 2-word phrases (e.g., "Habit Loop", "Cognitive Load", "Stoic Philosophy")
    const phraseRe = /\b([A-Z][a-z]{2,18}\s+[A-Z][a-z]{2,18})\b/g;
    let m: RegExpExecArray | null;
    while ((m = phraseRe.exec(corpus)) !== null) {
      const phrase = m[1];
      const parts = phrase.toLowerCase().split(/\s+/);
      if (parts.some((p) => KEYWORD_STOPWORDS.has(p))) continue;
      const key = phrase.toLowerCase();
      const prev = counts.get(key);
      counts.set(key, { display: phrase, score: (prev?.score || 0) + 2.4 });
    }

    // Meaningful single content terms
    const words = corpus.match(/\b[A-Za-z][a-z]{4,18}\b/g) || [];
    for (const w of words) {
      const key = w.toLowerCase();
      if (KEYWORD_STOPWORDS.has(key)) continue;
      const prev = counts.get(key);
      const display = prev?.display || (w[0].toUpperCase() + w.slice(1).toLowerCase());
      counts.set(key, { display, score: (prev?.score || 0) + 1 });
    }

    const ranked = Array.from(counts.values())
      .filter((entry) => entry.score >= 2)
      .sort((a, b) => b.score - a.score)
      .slice(0, 14);

    for (const item of ranked) {
      if (results.length >= 18) break;
      pushTerm(item.display, 'book');
    }
  }

  return results.slice(0, 18);
}

const GENERIC_DRAFT_TITLES = new Set([
  'untitled',
  'untitled reflection',
  'untitled draft',
  'morning notes',
  'morning thoughts',
  'daily note',
  'reflection',
  'quick note',
  'notes',
  'draft',
]);

/**
 * Extracts crisp concept chips from Solis draft titles, body text, [[wikilinks]], and #tags
 * so even a 25-word spark steers Stage-1 research & podcast angles accurately.
 */
export function extractDraftKeywords(
  drafts: Array<{ title?: string; content?: string }>
): BookKeywordCandidate[] {
  const results: BookKeywordCandidate[] = [];
  const seen = new Set<string>();

  const pushTerm = (term: string, source: BookKeywordCandidate['source']) => {
    const clean = term.replace(/\s+/g, ' ').replace(/^[\W_]+|[\W_]+$/g, '').trim();
    if (clean.length < 3 || clean.length > 44) return;
    const key = clean.toLowerCase();
    if (seen.has(key) || KEYWORD_STOPWORDS.has(key) || GENERIC_DRAFT_TITLES.has(key)) return;
    seen.add(key);
    results.push({ term: clean, source });
  };

  for (const d of drafts.slice(0, 5)) {
    const body = d.content || '';
    const title = (d.title || '').trim();

    // 1. [[Wikilinks]] and #tags inside the draft are the writer's highest-signal anchors
    const wikiRe = /\[\[([^\]|#]+)(?:\|[^\]]+)?\]\]/g;
    let wm: RegExpExecArray | null;
    while ((wm = wikiRe.exec(body)) !== null) {
      pushTerm(wm[1], 'book');
    }
    const tagRe = /(?:^|\s)#([A-Za-z][A-Za-z0-9_-]{2,28})/g;
    let tm: RegExpExecArray | null;
    while ((tm = tagRe.exec(body)) !== null) {
      pushTerm(tm[1].replace(/[-_]+/g, ' '), 'book');
    }

    // 2. Non-generic draft title & title phrases
    if (title && !GENERIC_DRAFT_TITLES.has(title.toLowerCase())) {
      const segments = title.split(/[:–—|]/).map((s) => s.trim()).filter(Boolean);
      for (const seg of segments) {
        if (seg.length <= 42) pushTerm(seg, 'title');
      }
    }
  }

  // 3. Body concepts (works even on 20-word sparks where strong content words appear once!)
  const corpus = drafts
    .slice(0, 5)
    .map((d) => `${d.title || ''}\n${d.content || ''}`)
    .join('\n')
    .replace(/\[\[|\]\]/g, ' ')
    .slice(0, 12_000);

  if (corpus.trim().length >= 12) {
    const counts = new Map<string, { display: string; score: number }>();

    // Capitalized 2-word phrases
    const capPhraseRe = /\b([A-Z][a-z]{2,18}\s+[A-Z][a-z]{2,18})\b/g;
    let pm: RegExpExecArray | null;
    while ((pm = capPhraseRe.exec(corpus)) !== null) {
      const phrase = pm[1];
      const parts = phrase.toLowerCase().split(/\s+/);
      if (parts.some((p) => KEYWORD_STOPWORDS.has(p))) continue;
      const key = phrase.toLowerCase();
      const prev = counts.get(key);
      counts.set(key, { display: phrase, score: (prev?.score || 0) + 2.5 });
    }

    // Adjacent meaningful lowercase 2-word concept pairs on short drafts (e.g. "creative boredom", "mental models")
    const rawWords = corpus.match(/\b[A-Za-z][a-z]{3,18}\b/g) || [];
    for (let i = 0; i < rawWords.length; i++) {
      const w = rawWords[i];
      const key = w.toLowerCase();
      if (KEYWORD_STOPWORDS.has(key) || GENERIC_DRAFT_TITLES.has(key)) continue;
      if (w.length >= 5) {
        const prev = counts.get(key);
        const display = prev?.display || (w[0].toUpperCase() + w.slice(1).toLowerCase());
        counts.set(key, { display, score: (prev?.score || 0) + 1.1 });
      }
      if (i + 1 < rawWords.length) {
        const nextW = rawWords[i + 1];
        const nextKey = nextW.toLowerCase();
        if (nextW.length >= 5 && !KEYWORD_STOPWORDS.has(nextKey) && nextKey !== key) {
          const pairKey = `${key} ${nextKey}`;
          const display = `${w[0].toUpperCase() + w.slice(1).toLowerCase()} ${nextW[0].toUpperCase() + nextW.slice(1).toLowerCase()}`;
          const prev = counts.get(pairKey);
          counts.set(pairKey, { display, score: (prev?.score || 0) + 1.4 });
        }
      }
    }

    const totalWords = rawWords.length;
    const minScore = totalWords < 100 ? 1.0 : 2.0;
    const ranked = Array.from(counts.values())
      .filter((entry) => entry.score >= minScore)
      .sort((a, b) => b.score - a.score)
      .slice(0, 14);

    for (const item of ranked) {
      if (results.length >= 14) break;
      pushTerm(item.display, 'book');
    }
  }

  return results.slice(0, 14);
}

/**
 * Automatically fetches clean external background articles (Wikipedia / reference context)
 * related to the book name, author, and selected keywords via our SSRF-hardened /api/rss proxy.
 */
export async function researchBookAndKeywords(
  bookTitle: string,
  author: string | undefined,
  selectedKeywords: string[]
): Promise<ExternalArticleContext[]> {
  const cleanTitle = bookTitle
    .replace(/\.(epub|pdf|md|txt|mp3|m4b)$/i, '')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .trim();
  const cleanAuthor = author && !/unknown/i.test(author) ? author.trim() : '';

  const queries: string[] = [];
  if (cleanTitle) {
    queries.push(cleanAuthor ? `${cleanTitle} ${cleanAuthor}` : `${cleanTitle} book`);
  }
  for (const kw of selectedKeywords.slice(0, 3)) {
    const trimmed = kw.trim();
    if (trimmed && trimmed.toLowerCase() !== cleanTitle.toLowerCase()) {
      queries.push(trimmed);
    }
  }
  if (queries.length === 0) return [];

  const res = await fetch('/api/rss', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'research', queries: queries.slice(0, 4) }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Auto-research failed (HTTP ${res.status}).`);
  }

  const rawArticles = Array.isArray(data?.articles) ? data.articles : [];
  return rawArticles
    .filter((a: unknown): a is { title: string; url: string; text: string; charCount?: number } => {
      return Boolean(a && typeof a === 'object' && 'url' in a && 'text' in a);
    })
    .map((a: { title: string; url: string; text: string; charCount?: number }, idx: number) => ({
      id: `ext-auto-${Date.now()}-${idx}`,
      title: String(a.title || 'External Reference').slice(0, 120),
      url: String(a.url),
      text: String(a.text),
      charCount: typeof a.charCount === 'number' ? a.charCount : String(a.text).length,
    }));
}

const RESEARCH_CACHE_PREFIX = 'lunaris_podcast_research_v1:';

export function buildResearchCacheKey(bookTitle: string, keywords: string[]): string {
  const normTitle = bookTitle.trim().toLowerCase().slice(0, 64);
  const normKws = [...keywords]
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean)
    .sort()
    .slice(0, 5)
    .join(',');
  return `${RESEARCH_CACHE_PREFIX}${normTitle}::${normKws}`;
}

export function loadCachedResearchAside(
  bookTitle: string,
  keywords: string[]
): ExternalArticleContext[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(buildResearchCacheKey(bookTitle, keywords));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { savedAt?: number; articles?: ExternalArticleContext[] };
    // Keep cached research dossiers fresh for 7 days
    if (!parsed.savedAt || Date.now() - parsed.savedAt > 7 * 24 * 60 * 60 * 1000) return [];
    return Array.isArray(parsed.articles) ? parsed.articles : [];
  } catch {
    return [];
  }
}

export function saveResearchAside(
  bookTitle: string,
  keywords: string[],
  articles: ExternalArticleContext[]
): void {
  if (typeof window === 'undefined' || articles.length === 0) return;
  try {
    window.localStorage.setItem(
      buildResearchCacheKey(bookTitle, keywords),
      JSON.stringify({ savedAt: Date.now(), articles: articles.slice(0, 4) })
    );
  } catch {
    // Storage quota exceeded — non-fatal
  }
}

/**
 * Standalone Stage-1 Web Research downloader: runs a fast, focused search brief
 * (via BYOK Gemini Live Google Search when enabled, plus free Wikipedia fallback),
 * saves the resulting research dossier aside in localStorage, and returns ready-to-use
 * ExternalArticleContext items so script generation NEVER times out (504) waiting on search.
 */
export async function downloadAndSaveWebResearch(params: {
  bookTitle: string;
  author?: string;
  keywords: string[];
  geminiApiKey?: string;
  useGoogleSearch: boolean;
}): Promise<{
  articles: ExternalArticleContext[];
  usedGoogleSearch: boolean;
  note?: string;
}> {
  const { callGeminiProxyDetailed } = await import('@/lib/ai/geminiClient');
  const collected: ExternalArticleContext[] = [];
  const seenUrls = new Set<string>();
  let usedGoogleSearch = false;
  let note: string | undefined;

  const cleanTitle = params.bookTitle.trim();
  const cleanAuthor = params.author && !/unknown/i.test(params.author) ? params.author.trim() : '';
  const kws = params.keywords.map((k) => k.trim()).filter(Boolean).slice(0, 6);

  // 1. Standalone fast BYOK Gemini Live Google Search dossier (short brief = fast, no 504!)
  if (params.useGoogleSearch && params.geminiApiKey?.trim()) {
    const briefPrompt = `Compile a concise, factual podcast research brief (350–500 words max, plain text bullet points) for a book discussion on:
- Book: "${cleanTitle}"${cleanAuthor ? ` by ${cleanAuthor}` : ''}
${kws.length > 0 ? `- Focus Keywords: ${kws.join(', ')}` : ''}

Include:
1. Author background and why they wrote this book
2. Key real-world context, cultural reception, or criticisms
3. Concrete outside examples or studies connected to the focus keywords
Keep it crisp and factual.`;

    const res = await callGeminiProxyDetailed({
      prompt: briefPrompt,
      systemInstruction:
        'You are a concise podcast researcher. Return a tight factual research brief with real context and zero fluff.',
      thinkingLevel: 'low',
      enableWebSearch: true,
      userApiKey: params.geminiApiKey.trim(),
    });

    if (res.ok && res.data?.text) {
      const hasCitations = Boolean(res.data.webSources && res.data.webSources.length > 0);
      usedGoogleSearch = !res.data.webSearchSkipped;
      if (res.data.webSearchSkipped) {
        note = 'Google Search Grounding requires a paid Gemini tier — saved AI + Wikipedia background dossier instead.';
      }
      const primaryUrl = res.data.webSources?.[0]?.url || 'https://en.wikipedia.org';
      const sourceLines = hasCitations
        ? `\n\nCited Web Sources:\n${res.data.webSources!.map((s) => `- ${s.title}: ${s.url}`).join('\n')}`
        : '';
      const text = `${res.data.text.trim()}${sourceLines}`.slice(0, 4_500);
      seenUrls.add(primaryUrl);
      collected.push({
        id: `ext-web-${Date.now()}`,
        title: usedGoogleSearch
          ? `Web Research Dossier: ${cleanTitle.slice(0, 48)}`
          : `Background Brief: ${cleanTitle.slice(0, 48)}`,
        url: primaryUrl,
        text,
        charCount: text.length,
      });
    } else if (res.error) {
      note = `Live Google Search skipped (${res.error.slice(0, 110)}) — used free Wikipedia auto-research instead.`;
    }
  }

  // 2. Supplement or fallback with fast free Wikipedia/reference articles via SSRF-safe /api/rss
  if (collected.length < 3) {
    try {
      const wikiArticles = await researchBookAndKeywords(cleanTitle, cleanAuthor, kws);
      for (const art of wikiArticles) {
        if (!seenUrls.has(art.url) && collected.length < 3) {
          seenUrls.add(art.url);
          collected.push(art);
        }
      }
    } catch {
      // Non-fatal if Wikipedia unreachable
    }
  }

  if (collected.length > 0) {
    saveResearchAside(cleanTitle, kws, collected);
  }

  return { articles: collected, usedGoogleSearch, note };
}
