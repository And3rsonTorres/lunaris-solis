import { PodcastEpisode, PodcastTurn } from '@/types/writing';

export interface PodcastVoiceOption {
  id: string;
  label: string;
  gender: 'female' | 'male';
  vibe: string;
}

/** Contrasting studio neural voices supported by /api/gemini/tts (clearly tagged Female / Male) */
export const PODCAST_VOICES: readonly PodcastVoiceOption[] = [
  // Female studio voices
  { id: 'Sulafat', label: 'Sulafat', gender: 'female', vibe: 'Warm NPR-style host' },
  { id: 'Aoede', label: 'Aoede', gender: 'female', vibe: 'Breezy, natural storyteller' },
  { id: 'Kore', label: 'Kore', gender: 'female', vibe: 'Clear & articulate anchor' },
  { id: 'Leda', label: 'Leda', gender: 'female', vibe: 'Expressive & curious' },
  { id: 'Zephyr', label: 'Zephyr', gender: 'female', vibe: 'Bright & sunlit' },
  { id: 'Callirrhoe', label: 'Callirrhoe', gender: 'female', vibe: 'Easy-going conversationalist' },
  { id: 'Vindemiatrix', label: 'Vindemiatrix', gender: 'female', vibe: 'Gentle & reflective' },
  // Male studio voices (deep & contrasting baritones first)
  { id: 'Charon', label: 'Charon', gender: 'male', vibe: 'Deep baritone critic' },
  { id: 'Orus', label: 'Orus', gender: 'male', vibe: 'Grounded, resonant co-host' },
  { id: 'Algenib', label: 'Algenib', gender: 'male', vibe: 'Rich, gravelly conversationalist' },
  { id: 'Fenrir', label: 'Fenrir', gender: 'male', vibe: 'Crisp, lively analyst' },
  { id: 'Algieba', label: 'Algieba', gender: 'male', vibe: 'Smooth, measured essayist' },
  { id: 'Puck', label: 'Puck', gender: 'male', vibe: 'Upbeat & playful' },
];

const FEMALE_NAME_HINTS =
  /^(nora|maya|clara|elena|sophia|emma|olivia|ava|chloe|zoe|aria|hannah|grace|sarah|rachel|emily|anna|julia|laura|lena|eliza|nadia|amara|priya|solis narrator)$/i;
const MALE_NAME_HINTS =
  /^(theo|leo|julian|marcus|liam|noah|oliver|lucas|ethan|james|daniel|david|alex|sam|max|ben|henry|jack|miles|arthur|owen|caleb|felix|nathan)$/i;

/**
 * Matches real contrasting studio voices to host names (Female + Deep Male contrast)
 * so Nora & Theo, Maya & Leo, Clara & Julian, or custom names sound unmistakably distinct.
 */
export function getRecommendedVoicesForHosts(
  hostAName: string,
  hostBName: string,
  twoHost: boolean
): { voiceA: string; voiceB: string } {
  const aTrim = hostAName.trim();
  const bTrim = hostBName.trim();

  // Named signature pairings for maximum natural contrast
  const aLower = aTrim.toLowerCase();
  const bLower = bTrim.toLowerCase();
  if (aLower === 'nora' && bLower === 'theo') return { voiceA: 'Sulafat', voiceB: 'Charon' };
  if (aLower === 'maya' && bLower === 'leo') return { voiceA: 'Sulafat', voiceB: 'Orus' };
  if (aLower === 'clara' && bLower === 'julian') return { voiceA: 'Aoede', voiceB: 'Algenib' };

  const aIsMale = MALE_NAME_HINTS.test(aTrim) && !FEMALE_NAME_HINTS.test(aTrim);
  const bIsMale = MALE_NAME_HINTS.test(bTrim) && !FEMALE_NAME_HINTS.test(bTrim);
  const bIsFemale = FEMALE_NAME_HINTS.test(bTrim) && !MALE_NAME_HINTS.test(bTrim);

  const voiceA = aIsMale ? 'Charon' : 'Sulafat';
  if (!twoHost) return { voiceA, voiceB: voiceA };

  const voiceB = bIsMale
    ? voiceA === 'Charon'
      ? 'Orus'
      : 'Charon'
    : bIsFemale
      ? voiceA === 'Sulafat'
        ? 'Aoede'
        : 'Sulafat'
      : voiceA === 'Charon'
        ? 'Sulafat'
        : 'Charon';

  return { voiceA, voiceB };
}

/**
 * Strips Gemini 3.8 inline vocal event tags (<short pause>, <breath>, <laugh>, <sigh>)
 * so transcripts and Web Speech fallback read cleanly without ever speaking tag names aloud.
 */
export function stripInlineVocalTags(text: string): string {
  return text
    .replace(/<(?:short pause|pause|long pause|breath|laugh|chuckle|sigh|gasp|cough|hmm)>/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const TARGET_SAMPLE_RATE = 24_000;
const PAUSE_BETWEEN_TURNS_SEC = 0.42;
const PAUSE_BETWEEN_SCENES_SEC = 0.34;
// 6 turns (~420 words, ~2.5 min) renders fast (~12–18s, zero Vercel 504 timeouts)
// while keeping full multi-speaker chemistry in just 2–3 TTS calls for 5–10 min episodes.
const SCENE_TURN_CHUNK_SIZE = 6;

const HOST_A_FALLBACK_STYLES = [
  'warm, natural podcast host speaking conversationally at a relaxed, unhurried pace',
  'thoughtful, engaged NPR-style host leaning into a key idea with natural warmth',
  'reflective, genuine storyteller pacing each point naturally',
];
const HOST_B_FALLBACK_STYLES = [
  'grounded, curious co-host reacting spontaneously in a real studio conversation',
  'conversational, gently skeptical co-host asking a sharp follow-up question',
  'warm, animated co-host connecting an insight with authentic enthusiasm',
];

function inferTurnDeliveryStyle(turn: PodcastTurn, index: number): string {
  if (turn.deliveryStyle?.trim()) {
    return turn.deliveryStyle.trim().slice(0, 120);
  }
  const text = turn.text;
  const isB = turn.speaker === 'hostB';
  if (/\?$/.test(text.trim()) || /\b(wait|hold on|really|but why)\b/i.test(text)) {
    return isB
      ? 'curious, spontaneously inquisitive co-host in a natural studio conversation'
      : 'warm, genuinely curious podcast host posing an intriguing question';
  }
  if (/!/.test(text) || /<laugh>/i.test(text)) {
    return isB
      ? 'animated, warmly amused co-host reacting naturally with lively energy'
      : 'warm, delighted podcast host reacting genuinely with conversational energy';
  }
  const pool = isB ? HOST_B_FALLBACK_STYLES : HOST_A_FALLBACK_STYLES;
  return pool[index % pool.length];
}

function resolveDistinctVoicesForEpisode(episode: PodcastEpisode): { voiceA: string; voiceB: string } {
  const recommended = getRecommendedVoicesForHosts(
    episode.hostAName || 'Nora',
    episode.hostBName || 'Theo',
    episode.turns.some((t) => t.speaker === 'hostB')
  );
  const voiceA = episode.hostAVoice?.trim() || recommended.voiceA;
  let voiceB = episode.hostBVoice?.trim() || recommended.voiceB;
  const hasHostB = episode.turns.some((t) => t.speaker === 'hostB');
  if (hasHostB && voiceA === voiceB) {
    const aOpt = PODCAST_VOICES.find((v) => v.id === voiceA);
    voiceB = aOpt?.gender === 'male' ? 'Sulafat' : 'Charon';
  }
  return { voiceA, voiceB };
}

/**
 * Plays a short 1-sentence voice audition sample via BYOK Gemini 3.8 Flash TTS
 * (or browser fallback if no API key) so the user can hear real voice contrast before rendering.
 */
export async function previewPodcastVoice(
  voiceId: string,
  hostName: string,
  apiKey?: string
): Promise<void> {
  const sampleText = `Hey, I'm ${hostName}. Let's unpack the real ideas behind your book at an easy, natural pace.`;
  const cleanKey = apiKey?.trim();
  if (cleanKey) {
    const res = await fetch('/api/gemini/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: sampleText,
        voice: voiceId,
        speaker: hostName,
        style: 'warm, natural, human studio podcast host introducing themselves',
        userApiKey: cleanKey,
      }),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error((errBody as { error?: string })?.error || `Voice preview failed (HTTP ${res.status}).`);
    }
    const buf = await res.arrayBuffer();
    const blob = new Blob([buf], { type: res.headers.get('Content-Type') || 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    audio.onended = () => URL.revokeObjectURL(url);
    audio.onerror = () => URL.revokeObjectURL(url);
    await audio.play();
    return;
  }

  // Zero-key browser voice preview
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(sampleText);
    const opt = PODCAST_VOICES.find((v) => v.id === voiceId);
    u.pitch = opt?.gender === 'male' ? 0.84 : 1.06;
    u.rate = 0.94;
    window.speechSynthesis.speak(u);
  }
}

/**
 * Pure RIFF/WAVE 16-bit mono PCM encoder.
 * Works identically in Node (unit tests) and browser environments.
 */
export function encodeMonoWav16(samples: Float32Array, sampleRate = TARGET_SAMPLE_RATE): ArrayBuffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataByteLength = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  return buffer;
}

/**
 * Linearly resamples a mono Float32Array from srcRate to dstRate.
 */
function resampleMono(input: Float32Array, srcRate: number, dstRate: number): Float32Array {
  if (srcRate === dstRate || input.length === 0) return input;
  const ratio = srcRate / dstRate;
  const outLen = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = input[idx] ?? 0;
    const s1 = input[Math.min(idx + 1, input.length - 1)] ?? s0;
    out[i] = s0 + (s1 - s0) * frac;
  }
  return out;
}

function decodeToResampledMono(decoded: AudioBuffer): Float32Array {
  const mono = new Float32Array(decoded.length);
  for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
    const chData = decoded.getChannelData(ch);
    for (let s = 0; s < decoded.length; s++) {
      mono[s] += chData[s] / decoded.numberOfChannels;
    }
  }
  return resampleMono(mono, decoded.sampleRate, TARGET_SAMPLE_RATE);
}

export interface SynthesizeWavProgress {
  completedTurns: number;
  totalTurns: number;
  statusMessage: string;
}

async function fetchTtsWithRetry(
  payload: Record<string, unknown>,
  signal: AbortSignal | undefined,
  onRateWait?: (retrySec: number) => void
): Promise<Response> {
  let res: Response | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    res = await fetch('/api/gemini/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    if (res.status === 429 && attempt === 0) {
      const retryAfter = Math.min(12, Math.max(3, Number(res.headers.get('Retry-After')) || 4));
      onRateWait?.(retryAfter);
      await new Promise((r) => setTimeout(r, retryAfter * 1000));
      continue;
    }
    break;
  }
  if (!res) {
    throw new Error('TTS request failed to reach server.');
  }
  return res;
}

/**
 * Synthesizes a PodcastEpisode via BYOK Gemini 3.8 Flash TTS (/api/gemini/tts, v1beta),
 * using coherent 4-turn multi-speaker scenes for 2-host episodes (natural back-and-forth
 * chemistry, unmistakably distinct voices, 4–6 calls for a 10-minute Deep Dive) with
 * automatic per-turn fallback if any scene truncates or errors, stitched into a single
 * 24 kHz mono WAV Blob with click-to-seek turn timestamps.
 */
export async function synthesizePodcastWav(
  episode: PodcastEpisode,
  apiKey: string,
  options: {
    onProgress?: (p: SynthesizeWavProgress) => void;
    signal?: AbortSignal;
    /** Force single per-turn synthesis instead of 4-turn multi-speaker scenes */
    forcePerTurn?: boolean;
  } = {}
): Promise<{ blob: Blob; durationSec: number; timedTurns: PodcastTurn[] }> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    throw new Error('A personal Gemini API key is required to render downloadable .wav podcast audio.');
  }
  if (episode.turns.length === 0) {
    throw new Error('Cannot render audio for an episode with no dialogue turns.');
  }

  const AudioCtx =
    typeof window !== 'undefined'
      ? window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;
  if (!AudioCtx) {
    throw new Error('Web Audio API is unavailable in this browser.');
  }

  const { voiceA, voiceB } = resolveDistinctVoicesForEpisode(episode);
  const hasTwoHosts = episode.turns.some((t) => t.speaker === 'hostB');
  const useChunkedMultiSpeaker = !options.forcePerTurn && hasTwoHosts && episode.turns.length >= 2;

  const audioCtx = new AudioCtx();
  const segments: Float32Array[] = [];
  const timedTurns: PodcastTurn[] = [];
  const turnPauseSamples = Math.round(TARGET_SAMPLE_RATE * PAUSE_BETWEEN_TURNS_SEC);
  const scenePauseSamples = Math.round(TARGET_SAMPLE_RATE * PAUSE_BETWEEN_SCENES_SEC);
  let cursorSamples = 0;

  const synthesizeSingleTurn = async (turn: PodcastTurn, index: number) => {
    const isB = turn.speaker === 'hostB';
    const voice = isB ? voiceB : voiceA;
    const style = inferTurnDeliveryStyle(turn, index);

    options.onProgress?.({
      completedTurns: index,
      totalTurns: episode.turns.length,
      statusMessage: `Rendering turn ${index + 1} of ${episode.turns.length} (${turn.speakerName} · ${voice})…`,
    });

    const res = await fetchTtsWithRetry(
      {
        text: turn.text,
        voice,
        speaker: turn.speakerName,
        style,
        userApiKey: cleanKey,
      },
      options.signal,
      (retryAfter) =>
        options.onProgress?.({
          completedTurns: index,
          totalTurns: episode.turns.length,
          statusMessage: `Pausing ${retryAfter}s for Gemini TTS rate limit…`,
        })
    );

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(
        (errBody as { error?: string })?.error ||
          `TTS synthesis failed on turn ${index + 1} (HTTP ${res.status}).`
      );
    }

    const rawBuf = await res.arrayBuffer();
    const decoded = await audioCtx.decodeAudioData(rawBuf.slice(0));
    const resampled = decodeToResampledMono(decoded);

    const startTime = Number((cursorSamples / TARGET_SAMPLE_RATE).toFixed(2));
    cursorSamples += resampled.length;
    const endTime = Number((cursorSamples / TARGET_SAMPLE_RATE).toFixed(2));

    segments.push(resampled);
    timedTurns.push({ ...turn, startTime, endTime });

    if (index < episode.turns.length - 1) {
      segments.push(new Float32Array(turnPauseSamples));
      cursorSamples += turnPauseSamples;
    }
  };

  try {
    if (useChunkedMultiSpeaker) {
      const totalScenes = Math.ceil(episode.turns.length / SCENE_TURN_CHUNK_SIZE);
      for (let startIdx = 0; startIdx < episode.turns.length; startIdx += SCENE_TURN_CHUNK_SIZE) {
        if (options.signal?.aborted) {
          throw new DOMException('Podcast rendering cancelled', 'AbortError');
        }
        const sceneNum = Math.floor(startIdx / SCENE_TURN_CHUNK_SIZE) + 1;
        const chunk = episode.turns.slice(startIdx, startIdx + SCENE_TURN_CHUNK_SIZE);
        const chunkSpeakers = new Set(chunk.map((t) => t.speaker));

        // If a tail chunk only has 1 speaker, render per turn directly
        if (chunkSpeakers.size < 2) {
          for (let j = 0; j < chunk.length; j++) {
            await synthesizeSingleTurn(chunk[j], startIdx + j);
          }
          continue;
        }

        options.onProgress?.({
          completedTurns: startIdx,
          totalTurns: episode.turns.length,
          statusMessage: `Synthesizing Scene ${sceneNum}/${totalScenes} (${episode.hostAName}·${voiceA} & ${episode.hostBName}·${voiceB})…`,
        });

        let sceneSucceeded = false;
        try {
          const res = await fetchTtsWithRetry(
            {
              turns: chunk.map((t, relIdx) => ({
                speaker: t.speakerName,
                voice: t.speaker === 'hostB' ? voiceB : voiceA,
                style: inferTurnDeliveryStyle(t, startIdx + relIdx),
                text: t.text,
              })),
              userApiKey: cleanKey,
            },
            options.signal,
            (retryAfter) =>
              options.onProgress?.({
                completedTurns: startIdx,
                totalTurns: episode.turns.length,
                statusMessage: `Pausing ${retryAfter}s for Gemini TTS rate limit…`,
              })
          );

          if (res.status === 401 || res.status === 403 || res.status === 429) {
            const errBody = await res.json().catch(() => ({}));
            throw new Error(
              (errBody as { error?: string })?.error ||
                `Gemini TTS rejected request (HTTP ${res.status}).`
            );
          }

          if (res.ok) {
            const rawBuf = await res.arrayBuffer();
            const decoded = await audioCtx.decodeAudioData(rawBuf.slice(0));
            const resampled = decodeToResampledMono(decoded);
            const sceneDurationSec = resampled.length / TARGET_SAMPLE_RATE;
            const sceneWords = chunk.reduce(
              (sum, t) => sum + t.text.trim().split(/\s+/).filter(Boolean).length,
              0
            );
            // Sanity check: reject clearly truncated scenes (< 225 WPM floor)
            const minSceneSec = Math.max(4, (sceneWords / 225) * 60);
            if (sceneDurationSec >= minSceneSec) {
              const sceneStartSec = cursorSamples / TARGET_SAMPLE_RATE;
              const totalChars = chunk.reduce((sum, t) => sum + Math.max(1, t.text.length), 0) || 1;
              let relCursor = sceneStartSec;
              for (const t of chunk) {
                const span = (Math.max(1, t.text.length) / totalChars) * sceneDurationSec;
                const startTime = Number(relCursor.toFixed(2));
                relCursor += span;
                const endTime = Number(relCursor.toFixed(2));
                timedTurns.push({ ...t, startTime, endTime });
              }
              segments.push(resampled);
              cursorSamples += resampled.length;
              if (startIdx + chunk.length < episode.turns.length) {
                segments.push(new Float32Array(scenePauseSamples));
                cursorSamples += scenePauseSamples;
                // Polite breather between multi-speaker scenes to stay within Free Tier RPM
                await new Promise((r) => setTimeout(r, 3_500));
              }
              sceneSucceeded = true;
            }
          }
        } catch (err) {
          if ((err as Error)?.name === 'AbortError') throw err;
          if (/rejected|denied|quota|rate|401|403|429/i.test((err as Error)?.message || '')) throw err;
        }

        if (!sceneSucceeded) {
          // Graceful per-turn fallback for this chunk so rendering never silently degrades
          for (let j = 0; j < chunk.length; j++) {
            await synthesizeSingleTurn(chunk[j], startIdx + j);
          }
        }
      }
    } else {
      for (let i = 0; i < episode.turns.length; i++) {
        if (options.signal?.aborted) {
          throw new DOMException('Podcast rendering cancelled', 'AbortError');
        }
        await synthesizeSingleTurn(episode.turns[i], i);
      }
    }

    const totalBuffer = new Float32Array(cursorSamples);
    let offset = 0;
    for (const seg of segments) {
      totalBuffer.set(seg, offset);
      offset += seg.length;
    }

    const wavBuffer = encodeMonoWav16(totalBuffer, TARGET_SAMPLE_RATE);
    const blob = new Blob([wavBuffer], { type: 'audio/wav' });
    const durationSec = Number((cursorSamples / TARGET_SAMPLE_RATE).toFixed(2));

    options.onProgress?.({
      completedTurns: episode.turns.length,
      totalTurns: episode.turns.length,
      statusMessage: 'Studio podcast audio ready!',
    });

    return { blob, durationSec, timedTurns };
  } finally {
    await audioCtx.close().catch(() => {});
  }
}

export interface WebSpeechEpisodeController {
  playFrom: (turnIndex: number) => void;
  pause: () => void;
  stop: () => void;
  setRate: (rate: number) => void;
}

const FEMALE_VOICE_HINTS =
  /female|samantha|victoria|karen|moira|tessa|zira|aria|jenny|ava|allison|susan|serena|kate|emma|sonia|libby|google us english/i;
const MALE_VOICE_HINTS =
  /\bmale\b|david|mark|alex|daniel|fred|guy|ryan|andrew|brian|christopher|george|oliver|arthur|thomas|james|google uk english male/i;

/**
 * Splits a long spoken turn into <= 175-character sentence chunks so Chrome/Edge
 * Web Speech API never hits its notorious 15-second utterance cutoff bug.
 */
function chunkTurnForWebSpeech(text: string): string[] {
  const sentences = text
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?])\s+/)
    .filter(Boolean);
  const chunks: string[] = [];
  let current = '';
  for (const s of sentences) {
    if (s.length > 175) {
      if (current) {
        chunks.push(current.trim());
        current = '';
      }
      // Split long clause on comma/semicolon/dash
      const subParts = s.split(/(?<=[,;—–])\s+/);
      let subCur = '';
      for (const p of subParts) {
        if ((subCur + ' ' + p).trim().length > 175 && subCur) {
          chunks.push(subCur.trim());
          subCur = p;
        } else {
          subCur = (subCur + ' ' + p).trim();
        }
      }
      if (subCur) chunks.push(subCur.trim());
      continue;
    }
    if ((current + ' ' + s).trim().length > 175 && current) {
      chunks.push(current.trim());
      current = s;
    } else {
      current = (current + ' ' + s).trim();
    }
  }
  if (current) chunks.push(current.trim());
  return chunks.length > 0 ? chunks : [text.slice(0, 175)];
}

/**
 * Zero-key fallback player using browser Web Speech API with sentence chunking
 * (fixes Chrome's 15s cutoff), contrasting male/female voice pairing, and natural pauses.
 */
export function createWebSpeechEpisodePlayer(
  turns: PodcastTurn[],
  callbacks: {
    onTurnChange: (index: number) => void;
    onPlayingChange: (playing: boolean) => void;
    onEnded: () => void;
  }
): WebSpeechEpisodeController {
  let activeIndex = 0;
  let rate = 0.94;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;

  const pickVoices = (): { voiceA: SpeechSynthesisVoice | null; voiceB: SpeechSynthesisVoice | null } => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return { voiceA: null, voiceB: null };
    }
    const voices = window.speechSynthesis.getVoices();
    const enVoices = voices.filter((v) => v.lang.toLowerCase().startsWith('en'));
    const pool = enVoices.length >= 2 ? enVoices : voices;
    if (pool.length === 0) return { voiceA: null, voiceB: null };

    // Pair genuinely contrasting voices (prefer Female-hint for Host A + Male-hint for Host B)
    const female = pool.find((v) => FEMALE_VOICE_HINTS.test(v.name) && !MALE_VOICE_HINTS.test(v.name));
    const male = pool.find((v) => MALE_VOICE_HINTS.test(v.name) && v.name !== female?.name);

    const voiceA = female || pool[0];
    const voiceB =
      male ||
      pool.find((v) => v.name !== voiceA.name && v.lang !== voiceA.lang) ||
      pool.find((v) => v.name !== voiceA.name) ||
      voiceA;

    return { voiceA, voiceB };
  };

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const speakTurn = (idx: number) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    clearTimer();
    if (stopped || idx < 0 || idx >= turns.length) {
      callbacks.onPlayingChange(false);
      if (!stopped && idx >= turns.length) callbacks.onEnded();
      return;
    }

    const myGen = ++generation;
    activeIndex = idx;
    callbacks.onTurnChange(idx);
    callbacks.onPlayingChange(true);

    const turn = turns[idx];
    const chunks = chunkTurnForWebSpeech(stripInlineVocalTags(turn.text));
    const { voiceA, voiceB } = pickVoices();

    const speakChunk = (chunkIdx: number) => {
      if (stopped || myGen !== generation) return;
      if (chunkIdx >= chunks.length) {
        timer = setTimeout(() => {
          if (!stopped && myGen === generation) speakTurn(idx + 1);
        }, 380);
        return;
      }

      const utter = new SpeechSynthesisUtterance(chunks[chunkIdx]);
      utter.rate = Math.max(0.75, Math.min(2.0, rate));
      if (turn.speaker === 'hostB') {
        if (voiceB) utter.voice = voiceB;
        utter.pitch = 0.84;
      } else {
        if (voiceA) utter.voice = voiceA;
        utter.pitch = 1.06;
      }
      utter.onend = () => {
        if (stopped || myGen !== generation) return;
        speakChunk(chunkIdx + 1);
      };
      utter.onerror = (ev) => {
        if (stopped || myGen !== generation) return;
        if (ev.error === 'canceled' || ev.error === 'interrupted') return;
        callbacks.onPlayingChange(false);
      };
      window.speechSynthesis.speak(utter);
    };

    // Chrome bug fix: wait 45ms after cancel() before starting a fresh utterance
    window.speechSynthesis.cancel();
    timer = setTimeout(() => {
      if (!stopped && myGen === generation) speakChunk(0);
    }, 45);
  };

  return {
    playFrom: (turnIndex: number) => {
      stopped = false;
      speakTurn(Math.max(0, Math.min(turnIndex, turns.length - 1)));
    },
    pause: () => {
      stopped = true;
      generation++;
      clearTimer();
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
      callbacks.onPlayingChange(false);
    },
    stop: () => {
      stopped = true;
      generation++;
      clearTimer();
      activeIndex = 0;
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
      callbacks.onPlayingChange(false);
    },
    setRate: (nextRate: number) => {
      rate = nextRate * 0.94;
      if (!stopped && typeof window !== 'undefined' && 'speechSynthesis' in window && window.speechSynthesis.speaking) {
        speakTurn(activeIndex);
      }
    },
  };
}
