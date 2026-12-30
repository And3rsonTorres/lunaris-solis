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
