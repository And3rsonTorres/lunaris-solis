import { WorkspaceSettings } from '@/types/workspace';

export const IS_WRITER_APP = process.env.NEXT_PUBLIC_APP_MODE === 'writer';

export const READER_APP_URL =
  (process.env.NEXT_PUBLIC_READER_APP_URL || 'https://lunaris-reader.vercel.app').replace(/\/+$/, '');

export const WRITER_APP_URL =
  (process.env.NEXT_PUBLIC_WRITER_APP_URL || 'https://solis-writer.vercel.app').replace(/\/+$/, '');

export interface SolisReflectionPayload {
  bookId?: string;
  bookTitle: string;
  bookAuthor?: string;
  resumeSpot?: string;
  progressPct?: number;
  isFinished?: boolean;
  quoteText?: string;
  quoteLocation?: string;
  source?: 'home' | 'finish' | 'selection' | 'details' | 'reader' | 'highlight' | 'wisdom';
}

export interface CrossAppLinkOptions {
  view?: string;
  noteId?: string;
  tab?: string;
  booksCount?: number;
  notesCount?: number;
  reflection?: SolisReflectionPayload;
}

const REFLECT_PREFIX = 'SOLREF1_';

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(encoded: string): Uint8Array {
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((encoded.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Encodes a book reflection handoff into a compact, URL-hash-safe token.
 * Passed strictly in the #hash fragment so private reading titles & quotes
 * never hit HTTP server logs and work instantaneously even without Turso sync.
 */
export function encodeReflectionPayload(payload: SolisReflectionPayload): string | null {
  const title = payload.bookTitle?.trim();
  if (!title) return null;
  const trimmed: SolisReflectionPayload = {
    bookId: payload.bookId,
    bookTitle: title.slice(0, 180),
    bookAuthor: payload.bookAuthor?.trim().slice(0, 120) || undefined,
    resumeSpot: payload.resumeSpot?.trim().slice(0, 90) || undefined,
    progressPct:
      typeof payload.progressPct === 'number' && Number.isFinite(payload.progressPct)
        ? Math.max(0, Math.min(100, Math.round(payload.progressPct)))
        : undefined,
    isFinished: payload.isFinished ? true : undefined,
    quoteText: payload.quoteText?.trim().replace(/\s+/g, ' ').slice(0, 900) || undefined,
    quoteLocation: payload.quoteLocation?.trim().slice(0, 60) || undefined,
    source: payload.source,
  };
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(trimmed));
    return `${REFLECT_PREFIX}${toBase64Url(bytes)}`;
  } catch {
    return null;
  }
}

export function decodeReflectionPayload(raw: string | null | undefined): SolisReflectionPayload | null {
  if (!raw || !raw.startsWith(REFLECT_PREFIX)) return null;
  try {
    const bytes = fromBase64Url(raw.slice(REFLECT_PREFIX.length));
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<SolisReflectionPayload> | null;
    if (!parsed || typeof parsed.bookTitle !== 'string' || !parsed.bookTitle.trim()) return null;
    return {
      bookId: typeof parsed.bookId === 'string' ? parsed.bookId : undefined,
      bookTitle: parsed.bookTitle.trim().slice(0, 180),
      bookAuthor: typeof parsed.bookAuthor === 'string' ? parsed.bookAuthor.trim().slice(0, 120) : undefined,
      resumeSpot: typeof parsed.resumeSpot === 'string' ? parsed.resumeSpot.trim().slice(0, 90) : undefined,
      progressPct:
        typeof parsed.progressPct === 'number' && Number.isFinite(parsed.progressPct)
          ? Math.max(0, Math.min(100, Math.round(parsed.progressPct)))
          : undefined,
      isFinished: Boolean(parsed.isFinished),
      quoteText: typeof parsed.quoteText === 'string' ? parsed.quoteText.trim().slice(0, 900) : undefined,
      quoteLocation: typeof parsed.quoteLocation === 'string' ? parsed.quoteLocation.trim().slice(0, 60) : undefined,
      source: parsed.source,
    };
  } catch {
    return null;
  }
}

export interface BrainVaultCapturePayload {
  title: string;
  sourceTitle?: string;
  sourceUrl?: string;
  timestampLabel?: string;
  quoteText?: string;
  bodyMarkdown?: string;
  tags?: string[];
  source?: 'vespera' | 'rss' | 'podcast' | 'solis' | 'external';
}

const CAPTURE_PREFIX = 'LUNCAP1_';

function sanitizeHttpsUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().slice(0, 1024);
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function sanitizeCaptureTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const clean = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const slug = item
      .trim()
      .toLowerCase()
      .replace(/^#+/, '')
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32);
    if (slug) clean.add(slug);
    if (clean.size >= 8) break;
  }
  return Array.from(clean);
}

/**
 * Encodes a quote/audio note handoff into a client-only URL #capture= token
 * for Lunaris Brain Vault (never logged by HTTP servers; scrubbed on arrival).
 */
export function encodeBrainVaultCapture(payload: BrainVaultCapturePayload): string | null {
  const title = payload.title?.trim();
  if (!title) return null;
  const trimmed: BrainVaultCapturePayload = {
    title: title.slice(0, 160),
    sourceTitle: payload.sourceTitle?.trim().slice(0, 160) || undefined,
    sourceUrl: sanitizeHttpsUrl(payload.sourceUrl),
    timestampLabel: payload.timestampLabel?.trim().slice(0, 32) || undefined,
    quoteText: payload.quoteText?.trim().replace(/\s+/g, ' ').slice(0, 1200) || undefined,
    bodyMarkdown: payload.bodyMarkdown?.trim().slice(0, 2400) || undefined,
    tags: sanitizeCaptureTags(payload.tags),
    source: payload.source,
  };
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(trimmed));
    return `${CAPTURE_PREFIX}${toBase64Url(bytes)}`;
  } catch {
    return null;
  }
}

export function decodeBrainVaultCapture(raw: string | null | undefined): BrainVaultCapturePayload | null {
  if (!raw || !raw.startsWith(CAPTURE_PREFIX)) return null;
  try {
    const bytes = fromBase64Url(raw.slice(CAPTURE_PREFIX.length));
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<BrainVaultCapturePayload> | null;
    if (!parsed || typeof parsed.title !== 'string' || !parsed.title.trim()) return null;
    const allowedSources = new Set(['vespera', 'rss', 'podcast', 'solis', 'external']);
    return {
      title: parsed.title.trim().slice(0, 160),
      sourceTitle: typeof parsed.sourceTitle === 'string' ? parsed.sourceTitle.trim().slice(0, 160) : undefined,
      sourceUrl: sanitizeHttpsUrl(parsed.sourceUrl),
      timestampLabel: typeof parsed.timestampLabel === 'string' ? parsed.timestampLabel.trim().slice(0, 32) : undefined,
      quoteText: typeof parsed.quoteText === 'string' ? parsed.quoteText.trim().slice(0, 1200) : undefined,
      bodyMarkdown: typeof parsed.bodyMarkdown === 'string' ? parsed.bodyMarkdown.trim().slice(0, 2400) : undefined,
      tags: sanitizeCaptureTags(parsed.tags),
      source:
        typeof parsed.source === 'string' && allowedSources.has(parsed.source)
          ? (parsed.source as BrainVaultCapturePayload['source'])
          : 'external',
    };
  } catch {
    return null;
  }
}

export function formatBrainVaultCaptureNote(
  payload: BrainVaultCapturePayload,
  todayIso: string
): { id: string; title: string; path: string; content: string; tags: string[]; links: string[] } {
  const safeTitle = payload.title.replace(/[\\/:*?"<>|]/g, '').trim() || `Captured Note ${todayIso}`;
  const tags = Array.from(new Set(['brain-vault', ...(payload.tags || []), payload.source || 'podcast']));
  const links = payload.sourceTitle ? [payload.sourceTitle] : [];

  const fmLines = [
    '---',
    `title: "${safeTitle.replace(/"/g, '\\"')}"`,
    `created: ${todayIso}`,
    `source: ${payload.source || 'vespera'}`,
    ...(payload.sourceTitle ? [`from: "${payload.sourceTitle.replace(/"/g, '\\"')}"`] : []),
    ...(payload.timestampLabel ? [`timestamp: "${payload.timestampLabel.replace(/"/g, '\\"')}"`] : []),
    ...(payload.sourceUrl ? [`url: "${payload.sourceUrl}"`] : []),
    `tags: [${tags.join(', ')}]`,
    '---',
  ];

  const sections: string[] = [fmLines.join('\n'), `# ${safeTitle}`];
  const metaParts: string[] = [];
  if (payload.sourceTitle) metaParts.push(`**Source:** [[${payload.sourceTitle}]]`);
  if (payload.timestampLabel) metaParts.push(`**Timestamp:** \`${payload.timestampLabel}\``);
  if (payload.sourceUrl) metaParts.push(`[Open Episode](${payload.sourceUrl})`);
  if (metaParts.length > 0) sections.push(metaParts.join(' · '));

  if (payload.quoteText) {
    sections.push(`> [!QUOTE] Captured Passage\n> ${payload.quoteText.replace(/\n/g, '\n> ')}`);
  }
  if (payload.bodyMarkdown) {
    sections.push(`## Notes & Takeaways\n\n${payload.bodyMarkdown}`);
  }
  sections.push(tags.map((t) => `#${t}`).join(' '));

  const suffix = Date.now().toString(36).slice(-4);
  const id = `${safeTitle} (${todayIso}-${suffix}).md`;
  return {
    id,
    title: safeTitle,
    path: id,
    content: sections.join('\n\n') + '\n',
    tags,
    links,
  };
}

/**
 * Builds a deep-linked URL to the companion Reader or Writer Vercel app.
 * Uses the URL #hash fragment (never sent to HTTP servers or logs) to carry:
 *  - handoff=: short-lived (2-min) Base64URL BYOK Turso auto-pair token (when personal DB is configured)
 *  - reflect=: privacy-safe book/passage reflection payload for Solis
 *  - capture=: privacy-safe audio/podcast quote capture payload for Lunaris Brain Vault
 */
export function buildCrossAppUrl(
  target: 'reader' | 'writer',
  settings: WorkspaceSettings,
  options: CrossAppLinkOptions = {}
): string {
  // When testing locally on localhost / 127.0.0.1, stay on local routes (/ vs /writer) so swaps work locally too
  const isLocalHost =
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
  const baseUrl = isLocalHost
    ? `${window.location.origin}${target === 'writer' ? '/writer' : ''}`
    : target === 'writer'
    ? WRITER_APP_URL
    : READER_APP_URL;

  const query = new URLSearchParams();
  if (options.view) query.set('view', options.view);
  if (options.noteId) query.set('noteId', options.noteId);
  if (options.tab) query.set('tab', options.tab);

  const queryStr = query.toString();
  const baseWithPath = isLocalHost && target === 'writer' ? baseUrl : `${baseUrl}/`;
  let url = `${baseWithPath}${queryStr ? `?${queryStr}` : ''}`;

  const hashParams = new URLSearchParams();

  // Credentials are never placed in cross-app URL hashes (OBSYNC1_ retired).
  // Pair Lunaris & Solis once via encrypted OBSYNC2_ Device Sync.
  void settings;

  if (options.reflection) {
    const encodedReflect = encodeReflectionPayload(options.reflection);
    if (encodedReflect) {
      hashParams.set('reflect', encodedReflect);
    }
  }

  const hashStr = hashParams.toString();
  if (hashStr) {
    url += `#${hashStr}`;
  }

  return url;
}

/**
 * Smart companion-app swap:
 * - On mobile viewports or installed standalone PWAs: navigates in the same tab for a seamless app-swap feel.
 * - On desktop browsers: opens in a new tab so you can keep Lunaris and Solis side-by-side.
 */
export function navigateToCompanionApp(url: string): void {
  if (typeof window === 'undefined') return;
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
  const isCompactViewport = window.matchMedia?.('(max-width: 767px)').matches;

  if (isStandalone || isCompactViewport) {
    window.location.assign(url);
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}
