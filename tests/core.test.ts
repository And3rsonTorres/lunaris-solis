import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  discoverFeedUrlsFromHtml,
  exportOpml,
  extractCleanArticleText,
  mergeAndPruneFeedEpisodes,
  mergeRssSyncState,
  parseOpml,
  parseRssOrAtomFeed,
  parseTranscriptText,
  sanitizeShowNotesHtml,
} from '@/lib/rss/rssParser';
import { isPrivateOrReservedIp } from '@/lib/rss/ssrfGuard';
import { buildSegmentsFromWordInfo, buildTtsInteractionsPayload } from '@/lib/ai/geminiHelpers';
import { isDailyHighlightResurfaceEnabled, normalizeWorkspaceTheme } from '@/types/workspace';
import { getNotificationDiagnostics } from '@/lib/notifications/notificationEngine';
import {
  buildPodcastMarkdownExport,
  enforceTwoHostBalance,
  ensureDistinctHostVoices,
  filterSpoilerFreeHighlights,
  resolveSpeakerRole,
  validatePodcastScriptQuality,
} from '@/lib/audio/podcastScriptService';
import { extractBookKeywords, extractDraftKeywords } from '@/lib/audio/bookContextExtractor';
import { getRecommendedVoicesForHosts, stripInlineVocalTags } from '@/lib/audio/podcastAudio';
import {
  GATE_COOLDOWN_MS,
  evaluateTalkItOutGate,
  lockGateAfterSprint,
  recordDraftWordChange,
} from '@/lib/writing/talkItOutGate';
import { applyLocalPodcastAudioFlags, mergeTalkItOutSessions } from '@/lib/storage/idb';
import {
  decodeBrainVaultCapture,
  encodeBrainVaultCapture,
  formatBrainVaultCaptureNote,
} from '@/lib/appLinks';
import type { Book, BookHighlight } from '@/types/book';
import type { PodcastEpisode } from '@/types/writing';

const repoRoot = process.cwd();
let passed = 0;

function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`✓ ${name}`);
}

// 1. Version & Service Worker Cache Parity (prevents silent drift on releases)
test('package.json version matches public/sw.js CACHE_VERSION and changelog.ts', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { version: string };
  const sw = fs.readFileSync(path.join(repoRoot, 'public/sw.js'), 'utf8');
  const changelog = fs.readFileSync(path.join(repoRoot, 'src/lib/pwa/changelog.ts'), 'utf8');

  const expectedCache = `lunaris-solis-v${pkg.version}`;
  assert.ok(
    sw.includes(`const CACHE_VERSION = '${expectedCache}';`),
    `Expected public/sw.js CACHE_VERSION to be '${expectedCache}'`
  );
  assert.ok(
    changelog.includes(`'${pkg.version}'`),
    `Expected src/lib/pwa/changelog.ts to reference version '${pkg.version}'`
  );
});

// 2. Theme Backward Compatibility (obsidian-* -> celestial palette)
test('normalizeWorkspaceTheme & boot-init.js migrate legacy obsidian-* theme IDs', () => {
  assert.equal(normalizeWorkspaceTheme('obsidian-dark'), 'midnight-slate');
  assert.equal(normalizeWorkspaceTheme('obsidian-oled'), 'eclipse-oled');
  assert.equal(normalizeWorkspaceTheme('midnight-slate'), 'midnight-slate');
  assert.equal(normalizeWorkspaceTheme('eclipse-oled'), 'eclipse-oled');
  assert.equal(normalizeWorkspaceTheme('solis-light'), 'solis-light');
  assert.equal(normalizeWorkspaceTheme('unknown-theme', 'lunaris-dark'), 'lunaris-dark');

  const bootJs = fs.readFileSync(path.join(repoRoot, 'public/boot-init.js'), 'utf8');
  assert.ok(bootJs.includes("'obsidian-dark': 'midnight-slate'"));
  assert.ok(bootJs.includes("'obsidian-oled': 'eclipse-oled'"));
});

// 3. RSS 2.0 + iTunes + Podcasting 2.0 + Atom + HTML Discovery + XSS Sanitizer
test('RSS/Atom parser, HTML feed auto-discovery, article extractor & XSS sanitizer', () => {
  const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:podcast="https://podcastindex.org/namespace/1.0">
  <channel>
    <title>Test Daily Podcast</title>
    <item>
      <title>Episode 1</title>
      <guid>ep-1</guid>
      <pubDate>Tue, 22 Dec 2026 10:30:00 +0000</pubDate>
      <itunes:duration>520</itunes:duration>
      <enclosure url="https://cdn.example.com/audio.mp3" length="4220483" type="audio/mpeg" />
      <description><![CDATA[<p>Safe <script>alert(1)</script><a href="javascript:evil()">bad</a><a href="https://example.com/ok">ok</a></p>]]></description>
      <podcast:transcript url="https://cdn.example.com/tr.vtt" type="text/vtt" language="en" />
    </item>
  </channel>
</rss>`;
  const parsed = parseRssOrAtomFeed(rss, 'https://cdn.example.com/podcast.rss');
  assert.equal(parsed.feed.kind, 'podcast');
  assert.equal(parsed.episodes[0].durationSec, 520);
  assert.equal(parsed.episodes[0].transcriptLinks?.[0]?.url, 'https://cdn.example.com/tr.vtt');
  assert.ok(!parsed.episodes[0].showNotesHtml?.includes('<script'));
  assert.ok(!parsed.episodes[0].showNotesHtml?.includes('javascript:'));

  const html = `<html><head><title>Blog</title><link rel="alternate" type="application/rss+xml" href="/feed.xml" /></head><body><nav>Skip</nav><article><p>Essay text.</p></article></body></html>`;
  assert.deepEqual(discoverFeedUrlsFromHtml(html, 'https://blog.example.com/about'), ['https://blog.example.com/feed.xml']);
  assert.ok(extractCleanArticleText(html).text.includes('Essay text.'));
  assert.ok(!sanitizeShowNotesHtml('<img src=x onerror=alert(1)><p>Clean</p>').includes('onerror'));
});

// 4. WebVTT / SRT Transcripts, OPML Round-Trip, 50-Episode Cap & LWW Merge
test('WebVTT/SRT transcripts, OPML export/import, 50-cap pruner & Turso LWW merge', () => {
  const vttCues = parseTranscriptText('WEBVTT\n\n00:00:01.000 --> 00:00:04.500\n<v Host>Welcome.', 'text/vtt');
  assert.equal(vttCues.length, 1);
  assert.equal(vttCues[0].speaker, 'Host');

  const srtCues = parseTranscriptText('1\n00:01:02,500 --> 00:01:06,000\nHello.', 'application/srt');
  assert.equal(srtCues[0].startSec, 62.5);

  const opml = exportOpml([
    { id: 'f1', feedUrl: 'https://example.com/podcast.rss', title: 'Show', kind: 'podcast', autoRefresh: true, createdAt: 1, updatedAt: 1 },
  ]);
  assert.equal(parseOpml(opml)[0].feedUrl, 'https://example.com/podcast.rss');

  const pinned = { id: 'old_pin', feedId: 'f1', guid: 'old', title: 'Pinned', pubDateMs: 1000, summaryText: '', bookmarked: true, updatedAt: 1000 };
  const fresh60 = Array.from({ length: 60 }, (_, i) => ({
    id: `ep_${i}`,
    feedId: 'f1',
    guid: `g_${i}`,
    title: `Ep ${i}`,
    pubDateMs: 10_000 + i * 1000,
    summaryText: '',
    updatedAt: 10_000 + i * 1000,
  }));
  const pruned = mergeAndPruneFeedEpisodes([pinned], fresh60, 50);
  assert.equal(pruned.length, 51);
  assert.ok(pruned.some((e) => e.id === 'old_pin'));

  const merged = mergeRssSyncState(
    { feeds: [], progress: {}, deletedFeedIds: { f_del: 500 } },
    { feeds: [{ id: 'f_del', feedUrl: 'https://x.com/rss', title: 'X', kind: 'podcast', autoRefresh: true, createdAt: 100, updatedAt: 200 }], progress: {} }
  );
  assert.equal(merged.feeds.length, 0);
});

// 5. SSRF Private/Reserved IP Blocklist
test('SSRF guard blocks private, loopback, link-local, metadata & IPv6 ULA ranges', () => {
  for (const ip of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', '::ffff:127.0.0.1', 'fc00::1', 'fe80::1']) {
    assert.equal(isPrivateOrReservedIp(ip), true, `Expected ${ip} blocked`);
  }
  assert.equal(isPrivateOrReservedIp('1.1.1.1'), false);
});

// 6. Gemini Interactions API TTS & UTF-8 Transcribe Helpers
test('Gemini 3.8 multi-speaker TTS payload & UTF-8 byte-offset word_info slicer', () => {
  const payload = buildTtsInteractionsPayload(
    [
      { speaker: 'Host A', voice: 'Kore', text: 'Hello world.' },
      { speaker: 'Host B', voice: 'Puck', text: 'Great insight!' },
    ],
    new Set(['Kore', 'Puck'])
  );
  assert.equal(payload.speechConfig.length, 2);
  assert.equal(payload.input.length, 2);
  assert.equal(payload.isMultiSpeaker, true);
  assert.equal(payload.userInput[0].type, 'user_input');
  assert.equal(payload.userInput[0].content.length, 2);
  assert.ok(!Array.isArray(payload.generationSpeechConfig));
  assert.equal(payload.generationSpeechConfig.speakers.length, 2);

  const singlePayload = buildTtsInteractionsPayload(
    [{ speaker: 'Narrator', voice: 'Kore', text: 'Solo line.' }],
    new Set(['Kore', 'Puck'])
  );
  assert.equal(singlePayload.isMultiSpeaker, false);
  assert.ok(Array.isArray(singlePayload.generationSpeechConfig));
  assert.equal(singlePayload.generationSpeechConfig[0].voice, 'Kore');

  const text = 'Café — naïve';
  const cafeBytes = Buffer.byteLength('Café', 'utf8');
  const dashStart = Buffer.byteLength('Café — ', 'utf8');
  const totalBytes = Buffer.byteLength(text, 'utf8');
  const segs = buildSegmentsFromWordInfo(
    text,
    [
      { type: 'word_info', start_index: 0, end_index: cafeBytes, start_offset: '0s', end_offset: '1s', speaker_id: 'spk:0' },
      { type: 'word_info', start_index: dashStart, end_index: totalBytes, start_offset: '1.2s', end_offset: '2.5s', speaker_id: 'spk:1' },
    ],
    0,
    5
  );
  assert.equal(segs.length, 2);
  assert.equal(segs[0].text, 'Café');
  assert.equal(segs[1].text, 'naïve');
});

// 7. Notification Diagnostics & Spoiler-Free Highlight Cap
test('Notification diagnostics & spoiler-free highlight capping', () => {
  const quiet = getNotificationDiagnostics(
    { enabled: true, quietHoursEnabled: true, quietStart: '22:00', quietEnd: '08:00' },
    new Date('2026-12-25T23:30:00')
  );
  assert.equal(quiet.inQuietHours, true);

  const mockBook = {
    id: 'b1',
    title: 'Test Book',
    author: 'Author',
    format: 'pdf',
    currentPage: 50,
    totalPages: 200,
    progress: 0.25,
    addedAt: 1,
  } as Book;
  const mockHighlights = [
    { id: 'h1', bookId: 'b1', text: 'Safe highlight', pageNumber: 42, color: 'yellow', createdAt: 1 },
    { id: 'h2', bookId: 'b1', text: 'Spoiler highlight', pageNumber: 120, color: 'yellow', createdAt: 2 },
  ] as BookHighlight[];
  const filtered = filterSpoilerFreeHighlights(mockBook, mockHighlights);
  assert.equal(filtered.allowed.length, 1);
  assert.equal(filtered.allowed[0].id, 'h1');
});

// 8. Podcast 2-Host Enforcement, Distinct Voices & Quality Gate
test('Podcast script quality gate, speaker normalization & distinct host voice enforcement', () => {
  assert.equal(resolveSpeakerRole('hostB', true, 'Theo'), 'hostB');
  assert.equal(resolveSpeakerRole('Host B', true, 'Theo'), 'hostB');
  assert.equal(resolveSpeakerRole('Theo', true, 'Theo'), 'hostB');
  assert.equal(resolveSpeakerRole('speaker_2', true, 'Theo'), 'hostB');

  const voices = ensureDistinctHostVoices(true, 'Kore', 'Kore');
  assert.notEqual(voices.hostAVoice, voices.hostBVoice);

  const collapsed = Array.from({ length: 8 }, (_, i) => ({
    id: `t-${i}`,
    speaker: 'hostA' as const,
    speakerName: 'Nora',
    text: 'This is a substantive turn discussing the core argument and concrete examples from chapter three of the book.',
  }));
  const balanced = enforceTwoHostBalance(collapsed, true, 'Nora', 'Theo');
  assert.equal(balanced.filter((t) => t.speaker === 'hostB').length, 4);

  const stubQuality = validatePodcastScriptQuality(
    [{ id: '1', speaker: 'hostA', speakerName: 'Nora', text: 'Too short.' }],
    { twoHost: true, minWords: 340, minTurns: 8 }
  );
  assert.equal(stubQuality.ok, false);

  const goodTurns = Array.from({ length: 8 }, (_, i) => ({
    id: `g-${i}`,
    speaker: (i % 2 === 1 ? 'hostB' : 'hostA') as 'hostA' | 'hostB',
    speakerName: i % 2 === 1 ? 'Theo' : 'Nora',
    text: 'Here we unpack the concrete tension in chapter three where the author contrasts deliberate attention with reactive habit loops, and we connect that directly to the reader highlight about protecting morning focus before checking messages or external feeds.'.repeat(1),
  }));
  const goodQuality = validatePodcastScriptQuality(goodTurns, {
    twoHost: true,
    minWords: 280,
    minTurns: 8,
  });
  assert.equal(goodQuality.ok, true);

  const exported = buildPodcastMarkdownExport({
    id: 'pod-test-1',
    appOrigin: 'lunaris',
    title: 'Book Club: Attention & Craft',
    format: 'book-club',
    length: 'standard',
    sourceIds: ['b1'],
    sourceTitles: ['Deep Work'],
    linkedHighlightIds: [],
    hostAVoice: 'Kore',
    hostBVoice: 'Puck',
    hostAName: 'Nora',
    hostBName: 'Theo',
    turns: goodTurns,
    showNotes: {
      coreThesis: 'Deliberate focus beats shallow multitasking.',
      keyInsights: ['Protect morning blocks.'],
      blindSpots: ['Collaborative teams need async norms.'],
      followUpPrompts: ['Audit your next week.'],
      groundingLabel: 'Grounded in 9.2k chars (Ch. 1–4) · 1 external article · Live Web Research',
      externalSources: [
        { title: 'Essay on Deep Work', url: 'https://example.com/deep-work', kind: 'url' },
        { title: 'Cal Newport Interview', url: 'https://example.com/interview', kind: 'web-search' },
      ],
    },
    engineUsed: 'ai-gemini',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  assert.ok(exported.markdown.includes('Grounded in 9.2k chars'));
  assert.ok(exported.markdown.includes('## Sources & Research'));
  assert.ok(exported.markdown.includes('[Essay on Deep Work](https://example.com/deep-work)'));
  assert.ok(exported.markdown.includes('(Web Research)'));

  const kws = extractBookKeywords(
    {
      id: 'b-kw',
      title: 'Atomic Habits: Tiny Changes, Remarkable Results',
      author: 'James Clear',
      format: 'epub',
      progress: 0.5,
      addedAt: Date.now(),
    } as unknown as Book,
    'Habit Loop builds Identity Change over time. Habit Loop reinforces cues and cravings. Compounding systems beat isolated goals when Identity Change takes root.'
  );
  assert.ok(kws.some((k) => k.source === 'title' && /Atomic Habits/i.test(k.term)));
  assert.ok(kws.some((k) => k.source === 'title' && /James Clear/i.test(k.term)));
  assert.ok(kws.some((k) => k.source === 'book' && /Habit Loop|Identity Change/i.test(k.term)));

  assert.deepEqual(getRecommendedVoicesForHosts('Nora', 'Theo', true), {
    voiceA: 'Sulafat',
    voiceB: 'Charon',
  });
  assert.deepEqual(getRecommendedVoicesForHosts('Maya', 'Leo', true), {
    voiceA: 'Sulafat',
    voiceB: 'Orus',
  });
  assert.deepEqual(getRecommendedVoicesForHosts('Clara', 'Julian', true), {
    voiceA: 'Aoede',
    voiceB: 'Algenib',
  });
  assert.deepEqual(getRecommendedVoicesForHosts('Marcus', 'Alex', true), {
    voiceA: 'Charon',
    voiceB: 'Orus',
  });
  assert.equal(
    stripInlineVocalTags('Wait... <short pause> that is <breath> huge! <laugh>'),
    'Wait... that is huge!'
  );
});

// 9. Solis Talk It Out Write-to-Unlock (+75w), Draft Concept Chips & Session Merge
test('Solis Write-to-Unlock (+75 typed words, excludes auto-insert, 2h/morning reset), draft keywords & session merge', () => {
  const startMs = new Date('2026-12-30T10:00:00').getTime();
  let gate = lockGateAfterSprint(40, 'draft-1', startMs, 75);
  assert.equal(evaluateTalkItOutGate(gate, startMs).isLocked, true);
  assert.equal(evaluateTalkItOutGate(gate, startMs).wordsRemaining, 75);

  // Auto-inserting 60 words from Off-Ramp must NOT earn unlock credit
  gate = recordDraftWordChange(gate, 100, { draftId: 'draft-1', isAutoInsert: true, nowMs: startMs + 10_000 });
  assert.equal(gate.earnedWords, 0);
  assert.equal(gate.lastObservedWordCount, 100);
  assert.equal(evaluateTalkItOutGate(gate, startMs + 10_000).isLocked, true);

  // Typing 5 increments of 15 words (= 75 freshly typed words) unlocks cleanly
  let wc = 100;
  for (let i = 0; i < 5; i++) {
    wc += 15;
    gate = recordDraftWordChange(gate, wc, { draftId: 'draft-1', isAutoInsert: false, nowMs: startMs + 30_000 + i * 5000 });
  }
  assert.equal(evaluateTalkItOutGate(gate, startMs + 60_000).isLocked, false);

  // 2-hour cooldown resets automatically
  const lockedForCooldown = lockGateAfterSprint(20, 'draft-2', startMs, 75);
  const after2h = evaluateTalkItOutGate(lockedForCooldown, startMs + GATE_COOLDOWN_MS + 1000);
  assert.equal(after2h.isLocked, false);
  assert.equal(after2h.resetReason, 'cooldown');

  // Morning date rollover resets automatically even if <2 hours (e.g. 23:30 -> 00:15)
  const lateNight = new Date('2026-12-30T23:30:00').getTime();
  const nextMorning = new Date('2026-12-31T00:15:00').getTime();
  const lateGate = lockGateAfterSprint(20, 'draft-3', lateNight, 75);
  const morningEval = evaluateTalkItOutGate(lateGate, nextMorning);
  assert.equal(morningEval.isLocked, false);
  assert.equal(morningEval.resetReason, 'new-morning');

  // Draft body concept extraction skips generic title ("Morning Notes") and pulls wikilinks, tags & body ideas
  const draftKws = extractDraftKeywords([
    {
      title: 'Morning Notes',
      content:
        'After reading [[Deep Work]], I realized creative boredom during quiet walking sparks sharper mental models than constant audio input. #focus',
    },
  ]);
  assert.ok(!draftKws.some((k) => /morning notes/i.test(k.term)));
  assert.ok(draftKws.some((k) => /Deep Work/i.test(k.term)));
  assert.ok(draftKws.some((k) => /focus/i.test(k.term)));
  assert.ok(draftKws.some((k) => /Boredom|Mental Models|Walking/i.test(k.term)));

  // Talk It Out session LWW merge + deletion tombstone
  const mergedSessions = mergeTalkItOutSessions(
    [
      {
        id: 'talk-keep',
        appOrigin: 'solis',
        draftTitle: 'Local Draft',
        hostName: 'Maya',
        hostVoice: 'Sulafat',
        mode: 'live-webrtc',
        durationSec: 180,
        turns: [],
        goldenLines: [],
        createdAt: 100,
        updatedAt: 200,
      },
    ],
    [
      {
        id: 'talk-del',
        appOrigin: 'solis',
        draftTitle: 'Deleted Remote',
        hostName: 'Leo',
        hostVoice: 'Charon',
        mode: 'live-websocket',
        durationSec: 90,
        turns: [],
        goldenLines: [],
        createdAt: 100,
        updatedAt: 150,
      },
    ],
    { 'talk-del': 300 }
  );
  assert.equal(mergedSessions.length, 1);
  assert.equal(mergedSessions[0].id, 'talk-keep');
});

// 10. Vespera -> Lunaris Brain Vault #capture= (LUNCAP1_) handoff & sanitization
test('LUNCAP1_ Brain Vault capture round-trips cleanly, rejects javascript: URLs & formats Markdown', () => {
  const token = encodeBrainVaultCapture({
    title: 'Attention & Quiet Commutes',
    sourceTitle: 'Deep Questions Ep. 42',
    sourceUrl: 'https://example.com/episodes/42',
    timestampLabel: '14:32',
    quoteText: 'Walking without notifications lets half-formed thoughts connect.',
    bodyMarkdown: '- Key idea: separate capture from editing.',
    tags: ['#Podcast', 'Vespera!', 'deep work'],
    source: 'vespera',
  });
  assert.ok(token && token.startsWith('LUNCAP1_'));

  const decoded = decodeBrainVaultCapture(token);
  assert.ok(decoded);
  assert.equal(decoded.title, 'Attention & Quiet Commutes');
  assert.equal(decoded.sourceTitle, 'Deep Questions Ep. 42');
  assert.equal(decoded.sourceUrl, 'https://example.com/episodes/42');
  assert.equal(decoded.timestampLabel, '14:32');
  assert.deepEqual(decoded.tags, ['podcast', 'vespera', 'deep-work']);

  // Reject unsafe URL schemes and bad prefixes
  const xssToken = encodeBrainVaultCapture({
    title: 'Unsafe Link Test',
    sourceUrl: 'javascript:alert(1)',
    source: 'vespera',
  });
  assert.equal(decodeBrainVaultCapture(xssToken)?.sourceUrl, undefined);
  assert.equal(decodeBrainVaultCapture('INVALID_abc'), null);

  const note = formatBrainVaultCaptureNote(decoded, '2026-12-31');
  assert.ok(note.content.includes('source: vespera'));
  assert.ok(note.content.includes('> [!QUOTE] Captured Passage'));
  assert.ok(note.content.includes('[[Deep Questions Ep. 42]]'));
  assert.ok(note.content.includes('`14:32`'));
  assert.ok(note.tags.includes('brain-vault') && note.tags.includes('vespera'));
});

// 11. Local WAV Podcast Hydration & Daily Highlight Resurface Preference
test('Local WAV audio flags survive script edits/Turso pulls & Daily Highlight Resurface defaults ON', () => {
  const episodes = [
    { id: 'pod-older', title: 'Older Ep', createdAt: 100, updatedAt: 100 },
    { id: 'pod-wav', title: 'Saved WAV Ep', createdAt: 200, updatedAt: 300 },
  ] as unknown as PodcastEpisode[];

  const hydrated = applyLocalPodcastAudioFlags(episodes, [
    'obsidian_podcast_episodes',
    'obsidian_podcast_audio_pod-wav',
  ]);
  assert.equal(hydrated.length, 2);
  assert.equal(hydrated[0].id, 'pod-wav');
  assert.equal(hydrated[0].hasLocalAudio, true);
  assert.equal(hydrated[1].id, 'pod-older');
  assert.equal(hydrated[1].hasLocalAudio, false);

  assert.equal(isDailyHighlightResurfaceEnabled(undefined), true);
  assert.equal(isDailyHighlightResurfaceEnabled({}), true);
  assert.equal(isDailyHighlightResurfaceEnabled({ showDailyHighlightResurface: true }), true);
  assert.equal(isDailyHighlightResurfaceEnabled({ showDailyHighlightResurface: false }), false);
});

console.log(`\nALL ${passed} CORE TESTS PASSED`);
