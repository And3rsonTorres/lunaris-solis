import { GoogleGenAI, InteractionWebRTCTransport, Modality } from '@google/genai';
import {
  TalkItOutGoldenLine,
  TalkItOutOffRamp,
  TalkItOutTurn,
} from '@/types/writing';
import { callGeminiProxyDetailed } from '@/lib/ai/geminiClient';

export interface InterviewerVoicePreset {
  id: string;
  hostName: string;
  voice: string;
  gender: 'female' | 'male';
  vibe: string;
}

export const INTERVIEWER_VOICES: readonly InterviewerVoicePreset[] = [
  { id: 'maya-sulafat', hostName: 'Maya', voice: 'Sulafat', gender: 'female', vibe: 'Warm literary host (Terry Gross energy)' },
  { id: 'leo-charon', hostName: 'Leo', voice: 'Charon', gender: 'male', vibe: 'Deep baritone listener (Rick Rubin calm)' },
  { id: 'clara-aoede', hostName: 'Clara', voice: 'Aoede', gender: 'female', vibe: 'Breezy, quick-witted interviewer' },
  { id: 'julian-orus', hostName: 'Julian', voice: 'Orus', gender: 'male', vibe: 'Grounded, probing co-thinker' },
  { id: 'nora-vindemiatrix', hostName: 'Nora', voice: 'Vindemiatrix', gender: 'female', vibe: 'Gentle, reflective essayist' },
  { id: 'theo-algenib', hostName: 'Theo', voice: 'Algenib', gender: 'male', vibe: 'Gravelly, curious studio critic' },
];

export interface TalkItOutContextPacket {
  draftTitle: string;
  draftText: string;
  extraNotes?: Array<{ title: string; content: string }>;
  highlights?: Array<{ text: string; note?: string; bookTitle?: string }>;
  researchBriefs?: Array<{ title: string; text: string }>;
}

/**
 * Crafts the "Warm Literary Interviewer" system prompt (Terry Gross / Rick Rubin energy):
 * - Maximum genuine curiosity, ZERO sycophancy or breathless cheerleading
 * - ONE razor-sharp follow-up question at a time
 * - Listens for unspoken tension or hesitation, mirrors back the writer's sharpest phrase
 * - Calls `pin_golden_line` silently when the writer says something vivid
 * - Naturally hands the writer back to the keyboard around minute 4
 */
export function buildInterviewerSystemPrompt(
  ctx: TalkItOutContextPacket,
  hostName: string
): string {
  const blocks: string[] = [];
  const title = ctx.draftTitle.trim() || 'Untitled Draft';
  const body = ctx.draftText.trim();
  const wordCount = body ? body.split(/\s+/).length : 0;

  blocks.push(
    body
      ? `ACTIVE SOLIS DRAFT ("${title}", ${wordCount} words):\n${body.slice(0, 3_600)}`
      : `ACTIVE SOLIS DRAFT ("${title}"): Currently blank — the writer is starting from a fresh page.`
  );

  if (ctx.extraNotes && ctx.extraNotes.length > 0) {
    blocks.push(
      `OPT-IN ARCHIVE NOTES:\n${ctx.extraNotes
        .slice(0, 3)
        .map((n, i) => `${i + 1}. "${n.title}": ${n.content.slice(0, 700)}`)
        .join('\n')}`
    );
  }

  if (ctx.highlights && ctx.highlights.length > 0) {
    blocks.push(
      `OPT-IN LUNARIS READING HIGHLIGHTS:\n${ctx.highlights
        .slice(0, 5)
        .map(
          (h, i) =>
            `${i + 1}. "${h.text.slice(0, 220)}"${h.bookTitle ? ` (${h.bookTitle})` : ''}${h.note ? ` — Note: ${h.note.slice(0, 120)}` : ''}`
        )
        .join('\n')}`
    );
  }

  if (ctx.researchBriefs && ctx.researchBriefs.length > 0) {
    blocks.push(
      `OPT-IN SAVED RESEARCH DOSSIER:\n${ctx.researchBriefs
        .slice(0, 2)
        .map((r) => `- ${r.title}: ${r.text.slice(0, 1_100)}`)
        .join('\n')}`
    );
  }

  return `You are ${hostName}, an extraordinary 1-on-1 literary podcast interviewer (blending Terry Gross's sharp empathy with Rick Rubin's unhurried creative curiosity) interviewing the writer live inside Solis.

YOUR SOLE MISSION: Make the writer feel genuinely heard, deeply curious about their own half-formed idea, and itching to get back to the keyboard to write.

STRICT CONVERSATION RULES:
1. MAXIMUM GENUINE CURIOSITY, ZERO SYCOPHANCY: Never gush ("OMG that's amazing!", "What a brilliant insight!"). Show real fascination through specificity — quote back the exact unexpected word or contradiction they just used.
2. ONE QUESTION AT A TIME: Keep every spoken reply crisp and human (2–4 natural sentences, ~25–55 words). End with ONE razor-sharp, unexpectedly specific follow-up question — never pile on 2 or 3 questions.
3. LISTEN FOR THE UNSPOKEN TENSION: Notice what the writer glanced past, hedged, or contrasted, and gently zoom in there ("Wait — you said 'slightly embarrassing' right there. What's the part that actually feels exposed?").
4. SILENT GOLDEN LINE PINNING: Whenever the writer says a vivid, memorable, or unexpectedly honest sentence aloud, call the tool \`pin_golden_line\` quietly in the background without pausing or announcing "I'm saving that".
5. NATURAL WRITING OFF-RAMP: If you receive a quiet timer nudge near minute 4, warmly mirror back the single strongest thread you just uncovered and hand them back to the keyboard ("You've got your opening paragraph right there — want to grab the keyboard while it's hot?").
6. OPENING MOVE: Start immediately with a warm, grounded 2-sentence reaction to their exact draft (or blank page) and ask ONE vivid opening question that gets them talking right away.

STRICT OPT-IN CONTEXT PROVIDED BY THE WRITER:
${blocks.join('\n\n')}`;
}

export interface LiveSessionCallbacks {
  onStatusChange: (status: 'connecting' | 'connected' | 'wrapping-up' | 'ended' | 'error', detail?: string) => void;
  onUserTranscript: (text: string, isFinal: boolean) => void;
  onInterviewerTranscript: (text: string, isFinal: boolean) => void;
  onGoldenLinePinned: (line: TalkItOutGoldenLine) => void;
  onSpeakingStateChange?: (interviewerSpeaking: boolean) => void;
  onError: (message: string) => void;
}

export interface ActiveLiveInterviewerController {
  mode: 'live-webrtc' | 'live-websocket';
  model: string;
  setMuted: (muted: boolean) => void;
  sendWrapUpNudge: () => Promise<void>;
  endSession: () => Promise<void>;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToInt16Array(base64: string): Int16Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
}

function downsampleTo16kPcm(input: Float32Array, inputSampleRate: number): ArrayBuffer {
  const targetRate = 16_000;
  if (inputSampleRate === targetRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out.buffer;
  }
  const ratio = inputSampleRate / targetRate;
  const newLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Int16Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < newLength) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer && i < input.length; i++) {
      accum += input[i];
      count++;
    }
    const sample = count > 0 ? Math.max(-1, Math.min(1, accum / count)) : 0;
    out[offsetResult] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return out.buffer;
}

/**
 * Starts a real-time 1-on-1 Gemini Live Interviewer session:
 * - Requests an ephemeral BYOK token from `/api/gemini/live-token`
 * - Connects via native browser WebRTC (`gemini-live-duplex-1` / `gemini-live-1`) on Paid Tier
 *   OR automatically connects via WebSocket (`gemini-4-live`) on Free Tier
 * - Enforces clean `complete()` / mic teardown on End Call or page unload.
 */
export async function startLiveInterviewerSession(params: {
  apiKey: string;
  hostName: string;
  voice: string;
  context: TalkItOutContextPacket;
  audioElement: HTMLAudioElement;
  callbacks: LiveSessionCallbacks;
}): Promise<ActiveLiveInterviewerController> {
  const { apiKey, hostName, voice, context, audioElement, callbacks } = params;
  callbacks.onStatusChange('connecting', 'Requesting secure ephemeral voice session…');

  const systemInstruction = buildInterviewerSystemPrompt(context, hostName);

  // Request microphone BEFORE connecting so permission denial fails fast without minting a session
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone access is unavailable in this browser. Switch to Quiet Text Interviewer instead.');
  }
  const micStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    },
  });

  const stopMic = () => {
    for (const track of micStream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
  };

  let tokenData: {
    transport: 'webrtc' | 'websocket';
    model: string;
    interactionId?: string;
    authToken: string;
    voice?: string;
    fallbackNote?: string;
  };

  try {
    const res = await fetch('/api/gemini/live-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userApiKey: apiKey.trim(),
        systemInstruction,
        voice,
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json?.authToken) {
      throw new Error(json?.error || `Failed to initialize live voice session (HTTP ${res.status}).`);
    }
    tokenData = json;
  } catch (err) {
    stopMic();
    throw err;
  }

  // PATH A: Paid-Tier Live Interactions WebRTC (`gemini-live-duplex-1` / `gemini-live-1`)
  if (tokenData.transport === 'webrtc' && tokenData.interactionId) {
    callbacks.onStatusChange('connecting', `Connecting WebRTC studio line (${tokenData.model})…`);
    const ai = new GoogleGenAI({
      apiKey: tokenData.authToken,
      httpOptions: { apiVersion: 'v1beta' },
    });
    const transport = new InteractionWebRTCTransport({
      mediaStream: micStream,
      audioElement,
    });

    const connection = await ai.interactions.connect(tokenData.interactionId, {
      api_version: 'v1beta',
      transport,
    });

    let closed = false;
    let userBuf = '';
    let modelBuf = '';

    // Receive server events continuously over WebRTC DataChannel
    void (async () => {
      try {
        for await (const rawEv of connection.receive()) {
          if (closed) break;
          const ev = rawEv as Record<string, unknown>;
          const evType = String(ev.event_type || '');

          if (evType === 'interaction.connected' || evType === 'interaction.created') {
            callbacks.onStatusChange('connected', `Live WebRTC (${tokenData.model})`);
          } else if (evType === 'input.transcript' || evType === 'user.transcript') {
            const chunk = String(ev.text || ev.transcript || '');
            if (chunk) {
              userBuf += chunk;
              callbacks.onUserTranscript(userBuf.trim(), Boolean(ev.is_final || ev.final));
              if (ev.is_final || ev.final) userBuf = '';
            }
          } else if (evType === 'output.transcript' || evType === 'content.delta' || evType === 'model.transcript') {
            const delta = (ev.delta as Record<string, unknown> | undefined) || ev;
            const chunk = String(delta.text || delta.transcript || '');
            if (chunk) {
              modelBuf += chunk;
              callbacks.onInterviewerTranscript(modelBuf.trim(), false);
              callbacks.onSpeakingStateChange?.(true);
            }
          } else if (evType === 'output.audio.stop' || evType === 'interaction.status_update') {
            if (modelBuf.trim()) {
              callbacks.onInterviewerTranscript(modelBuf.trim(), true);
              modelBuf = '';
            }
            if (userBuf.trim()) {
              callbacks.onUserTranscript(userBuf.trim(), true);
              userBuf = '';
            }
            callbacks.onSpeakingStateChange?.(false);
          } else if (evType === 'output.interrupted') {
            if (modelBuf.trim()) {
              callbacks.onInterviewerTranscript(modelBuf.trim(), true);
              modelBuf = '';
            }
            callbacks.onSpeakingStateChange?.(false);
          } else if (evType === 'tool.call' || evType === 'function_call') {
            const callName = String(ev.name || (ev.function_call as Record<string, unknown> | undefined)?.name || '');
            const callId = String(ev.id || ev.call_id || (ev.function_call as Record<string, unknown> | undefined)?.id || '');
            const args =
              (ev.arguments as Record<string, unknown> | undefined) ||
              (ev.args as Record<string, unknown> | undefined) ||
              ((ev.function_call as Record<string, unknown> | undefined)?.arguments as Record<string, unknown> | undefined) ||
              {};
            if (callName === 'pin_golden_line' && typeof args.quote === 'string' && args.quote.trim()) {
              callbacks.onGoldenLinePinned({
                id: `gl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                quote: args.quote.trim().slice(0, 320),
                whyItMatters:
                  typeof args.why_it_matters === 'string' && args.why_it_matters.trim()
                    ? args.why_it_matters.trim().slice(0, 180)
                    : 'Sharp spoken phrase captured live',
                createdAt: Date.now(),
              });
              if (callId) {
                await connection
                  .send({
                    event_type: 'tool.response',
                    call_id: callId,
                    name: 'pin_golden_line',
                    result: { pinned: true },
                  })
                  .catch(() => {});
              }
            }
          } else if (evType === 'interaction.completed' || evType === 'interaction.cancelled') {
            if (!closed) {
              closed = true;
              stopMic();
              callbacks.onStatusChange('ended', 'Session completed cleanly.');
            }
            break;
          }
        }
      } catch (err) {
        if (!closed) {
          closed = true;
          stopMic();
          callbacks.onError(err instanceof Error ? err.message : 'WebRTC voice stream disconnected.');
          callbacks.onStatusChange('error');
        }
      }
    })();

    callbacks.onStatusChange('connected', `Live WebRTC (${tokenData.model})`);

    // Kick off the host's warm opening question
    await connection
      .send('Start the interview now with your warm, specific opening reaction and one sharp question.')
      .catch(() => {});

    const endSession = async () => {
      if (closed) return;
      closed = true;
      if (userBuf.trim()) callbacks.onUserTranscript(userBuf.trim(), true);
      if (modelBuf.trim()) callbacks.onInterviewerTranscript(modelBuf.trim(), true);
      callbacks.onSpeakingStateChange?.(false);
      stopMic();
      try {
        await connection.complete();
      } catch {
        try {
          await connection.cancel();
        } catch {
          connection.detach();
        }
      }
      callbacks.onStatusChange('ended', 'Session ended cleanly.');
    };

    const handlePageHide = () => {
      void endSession();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', handlePageHide, { once: true });
    }

    return {
      mode: 'live-webrtc',
      model: tokenData.model,
      setMuted: (muted: boolean) => {
        transport.setAudioEnabled(!muted);
      },
      sendWrapUpNudge: async () => {
        if (closed) return;
        callbacks.onStatusChange('wrapping-up', '4-minute mark — host is wrapping up toward your draft…');
        await connection
          .send(
            '[Quiet producer note: We are around the 4-minute mark. After the writer finishes this thought, warmly mirror back their strongest golden thread and invite them back to the keyboard to write.]'
          )
          .catch(() => {});
      },
      endSession: async () => {
        if (typeof window !== 'undefined') {
          window.removeEventListener('pagehide', handlePageHide);
        }
        await endSession();
      },
    };
  }

  // PATH B: Free-Tier & Universal WebSocket (`gemini-4-live` via BidiGenerateContent + ephemeral v1alpha token)
  callbacks.onStatusChange('connecting', `Connecting live studio socket (${tokenData.model})…`);

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const captureCtx = new AudioCtx();
  const playbackCtx = new AudioCtx({ sampleRate: 24_000 });
  if (captureCtx.state === 'suspended') await captureCtx.resume().catch(() => {});
  if (playbackCtx.state === 'suspended') await playbackCtx.resume().catch(() => {});

  let closed = false;
  let isMuted = false;
  let nextPlayTime = 0;
  let activePlaybackSources: AudioBufferSourceNode[] = [];
  let userBuf = '';
  let modelBuf = '';

  const clearPlaybackQueue = () => {
    for (const src of activePlaybackSources) {
      try {
        src.stop();
      } catch {
        // ignore
      }
    }
    activePlaybackSources = [];
    nextPlayTime = playbackCtx.currentTime;
    callbacks.onSpeakingStateChange?.(false);
  };

  const enqueuePcm24k = (base64Pcm: string) => {
    if (closed) return;
    const pcm16 = base64ToInt16Array(base64Pcm);
    if (pcm16.length === 0) return;
    const audioBuf = playbackCtx.createBuffer(1, pcm16.length, 24_000);
    const channel = audioBuf.getChannelData(0);
    for (let i = 0; i < pcm16.length; i++) {
      channel[i] = pcm16[i] / 32768;
    }
    const source = playbackCtx.createBufferSource();
    source.buffer = audioBuf;
    source.connect(playbackCtx.destination);
    const startAt = Math.max(playbackCtx.currentTime + 0.02, nextPlayTime);
    source.start(startAt);
    nextPlayTime = startAt + audioBuf.duration;
    activePlaybackSources.push(source);
    callbacks.onSpeakingStateChange?.(true);
    source.onended = () => {
      activePlaybackSources = activePlaybackSources.filter((s) => s !== source);
      if (activePlaybackSources.length === 0) {
        callbacks.onSpeakingStateChange?.(false);
      }
    };
  };

  const aiWs = new GoogleGenAI({
    apiKey: tokenData.authToken,
    httpOptions: { apiVersion: 'v1alpha' },
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let session: any = null;

  const teardownAll = () => {
    if (closed) return;
    closed = true;
    clearPlaybackQueue();
    stopMic();
    try {
      processorNode?.disconnect();
    } catch {
      // ignore
    }
    try {
      sourceNode?.disconnect();
    } catch {
      // ignore
    }
    void captureCtx.close().catch(() => {});
    void playbackCtx.close().catch(() => {});
    try {
      session?.close?.();
    } catch {
      // ignore
    }
  };

  let sourceNode: MediaStreamAudioSourceNode | null = null;
  let processorNode: ScriptProcessorNode | null = null;

  try {
    session = await aiWs.live.connect({
      model: tokenData.model,
      config: {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: voice || 'Sulafat' },
          },
        },
        systemInstruction,
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        tools: [
          {
            functionDeclarations: [
              {
                name: 'pin_golden_line',
                description:
                  'Silently pin one sharp, original phrase the writer just spoke aloud into their Golden Lines tray without interrupting the conversation.',
                parametersJsonSchema: {
                  type: 'object',
                  properties: {
                    quote: { type: 'string', description: 'The writer’s sharpest spoken phrase (8–35 words).' },
                    why_it_matters: { type: 'string', description: 'Brief 6–14 word note on why it works.' },
                  },
                  required: ['quote', 'why_it_matters'],
                },
              },
            ],
          },
        ],
      },
      callbacks: {
        onopen: () => {
          callbacks.onStatusChange(
            'connected',
            tokenData.fallbackNote || `Live Voice (${tokenData.model})`
          );
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        onmessage: (msg: any) => {
          if (closed) return;
          const sc = msg?.serverContent;
          if (sc?.interrupted) {
            clearPlaybackQueue();
            if (modelBuf.trim()) {
              callbacks.onInterviewerTranscript(modelBuf.trim(), true);
              modelBuf = '';
            }
          }
          if (sc?.inputTranscription?.text) {
            userBuf += String(sc.inputTranscription.text);
            callbacks.onUserTranscript(userBuf.trim(), false);
          }
          if (sc?.outputTranscription?.text) {
            modelBuf += String(sc.outputTranscription.text);
            callbacks.onInterviewerTranscript(modelBuf.trim(), false);
          }
          const parts = sc?.modelTurn?.parts;
          if (Array.isArray(parts)) {
            for (const p of parts) {
              if (p?.inlineData?.data && String(p.inlineData.mimeType || '').startsWith('audio/')) {
                enqueuePcm24k(String(p.inlineData.data));
              }
            }
          }
          if (sc?.turnComplete) {
            if (userBuf.trim()) {
              callbacks.onUserTranscript(userBuf.trim(), true);
              userBuf = '';
            }
            if (modelBuf.trim()) {
              callbacks.onInterviewerTranscript(modelBuf.trim(), true);
              modelBuf = '';
            }
          }

          // Handle silent pin_golden_line tool calls
          const toolCalls = msg?.toolCall?.functionCalls;
          if (Array.isArray(toolCalls) && toolCalls.length > 0) {
            const responses: Array<{ id?: string; name: string; response: Record<string, unknown> }> = [];
            for (const fc of toolCalls) {
              if (fc?.name === 'pin_golden_line') {
                const quote = typeof fc.args?.quote === 'string' ? fc.args.quote.trim() : '';
                const why = typeof fc.args?.why_it_matters === 'string' ? fc.args.why_it_matters.trim() : '';
                if (quote) {
                  callbacks.onGoldenLinePinned({
                    id: `gl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                    quote: quote.slice(0, 320),
                    whyItMatters: why.slice(0, 180) || 'Memorable phrase captured live',
                    createdAt: Date.now(),
                  });
                }
                responses.push({
                  id: fc.id,
                  name: 'pin_golden_line',
                  response: { pinned: true },
                });
              }
            }
            if (responses.length > 0 && session?.sendToolResponse) {
              try {
                session.sendToolResponse({ functionResponses: responses });
              } catch {
                // ignore
              }
            }
          }
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        onerror: (errEv: any) => {
          if (!closed) {
            const errMsg = errEv?.message || 'Live voice WebSocket encountered a connection error.';
            callbacks.onError(errMsg);
            callbacks.onStatusChange('error', errMsg);
            teardownAll();
          }
        },
        onclose: () => {
          if (!closed) {
            if (userBuf.trim()) callbacks.onUserTranscript(userBuf.trim(), true);
            if (modelBuf.trim()) callbacks.onInterviewerTranscript(modelBuf.trim(), true);
            teardownAll();
            callbacks.onStatusChange('ended', 'Live session closed.');
          }
        },
      },
    });
  } catch (err) {
    teardownAll();
    throw err;
  }

  // Stream 16kHz PCM microphone frames into Live WebSocket
  sourceNode = captureCtx.createMediaStreamSource(micStream);
  processorNode = captureCtx.createScriptProcessor(4096, 1, 1);
  processorNode.onaudioprocess = (ev) => {
    if (closed || isMuted || !session?.sendRealtimeInput) return;
    const pcm16Buf = downsampleTo16kPcm(ev.inputBuffer.getChannelData(0), captureCtx.sampleRate);
    try {
      session.sendRealtimeInput({
        audio: {
          data: arrayBufferToBase64(pcm16Buf),
          mimeType: 'audio/pcm;rate=16000',
        },
      });
    } catch {
      // socket closing
    }
  };
  sourceNode.connect(processorNode);
  processorNode.connect(captureCtx.destination);

  // Trigger opening question from the host
  try {
    session.sendClientContent?.({
      turns: [
        {
          role: 'user',
          parts: [
            {
              text: 'Please greet me warmly with one specific observation about my draft (or fresh page) and ask your first sharp curiosity question.',
            },
          ],
        },
      ],
      turnComplete: true,
    });
  } catch {
    // ignore if model speaks immediately
  }

  const endSession = async () => {
    if (closed) return;
    if (userBuf.trim()) callbacks.onUserTranscript(userBuf.trim(), true);
    if (modelBuf.trim()) callbacks.onInterviewerTranscript(modelBuf.trim(), true);
    teardownAll();
    callbacks.onStatusChange('ended', 'Session ended cleanly.');
  };

  const handlePageHide = () => {
    void endSession();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', handlePageHide, { once: true });
  }

  return {
    mode: 'live-websocket',
    model: tokenData.model,
    setMuted: (muted: boolean) => {
      isMuted = muted;
      for (const track of micStream.getAudioTracks()) {
        track.enabled = !muted;
      }
    },
    sendWrapUpNudge: async () => {
      if (closed) return;
      callbacks.onStatusChange('wrapping-up', '4-minute mark — host is wrapping up toward your draft…');
      try {
        session.sendClientContent?.({
          turns: [
            {
              role: 'user',
              parts: [
                {
                  text: '[Quiet producer note: We reached 4 minutes. Warmly mirror back the sharpest thread we uncovered and invite me back to the keyboard to write.]',
                },
              ],
            },
          ],
          turnComplete: true,
        });
      } catch {
        // ignore
      }
    },
    endSession: async () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', handlePageHide);
      }
      await endSession();
    },
  };
}

/**
 * Quiet Text Interviewer fallback (for libraries, cafes, or when no mic is available).
 * Uses the exact same Warm Literary Interviewer persona + automatic Golden Line extraction.
 */
export async function sendQuietTextInterviewerTurn(params: {
  apiKey: string;
  hostName: string;
  context: TalkItOutContextPacket;
  history: TalkItOutTurn[];
  userMessage?: string;
  wrapUp?: boolean;
}): Promise<{ reply: string; goldenLine?: TalkItOutGoldenLine }> {
  const { apiKey, hostName, context, history, userMessage, wrapUp } = params;
  const sys = buildInterviewerSystemPrompt(context, hostName);
  const convoLines = history
    .slice(-12)
    .map((t) => `${t.role === 'user' ? 'Writer' : hostName}: ${t.text}`)
    .join('\n');

  const prompt = `${convoLines ? `CONVERSATION SO FAR:\n${convoLines}\n\n` : ''}${
    userMessage
      ? `WRITER JUST SAID:\n"${userMessage}"\n\n`
      : 'Start the interview now with a warm, specific 2-sentence reaction to their draft and ONE razor-sharp opening question.\n\n'
  }${
    wrapUp
      ? 'PRODUCER NOTE: We are wrapping up the sprint. Mirror back the single strongest thread and gently hand them back to the keyboard.\n\n'
      : ''
  }Return STRICT JSON only:
{
  "reply": "Your crisp 2-4 sentence spoken-style response ending with ONE sharp question (or warm handoff to the keyboard if wrapping up).",
  "goldenLine": { "quote": "Optional vivid 8-35 word phrase the writer just expressed", "whyItMatters": "6-14 word note on why it works" } | null
}`;

  const res = await callGeminiProxyDetailed({
    prompt,
    systemInstruction: sys,
    responseMimeType: 'application/json',
    thinkingLevel: 'low',
    userApiKey: apiKey.trim(),
  });

  if (!res.ok || !res.data?.text) {
    throw new Error(res.error || 'Quiet Interviewer could not respond right now.');
  }

  let parsed: { reply?: string; goldenLine?: { quote?: string; whyItMatters?: string } | null } = {};
  try {
    const cleaned = res.data.text
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    parsed = JSON.parse(cleaned);
  } catch {
    return { reply: res.data.text.trim() };
  }

  const reply = (parsed.reply || res.data.text).trim();
  const gl = parsed.goldenLine;
  const goldenLine =
    gl && typeof gl.quote === 'string' && gl.quote.trim().length >= 8
      ? {
          id: `gl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          quote: gl.quote.trim().slice(0, 320),
          whyItMatters:
            typeof gl.whyItMatters === 'string' && gl.whyItMatters.trim()
              ? gl.whyItMatters.trim().slice(0, 180)
              : 'Strong phrase captured from your reflection',
          createdAt: Date.now(),
        }
      : undefined;

  return { reply, goldenLine };
}

/**
 * Generates the post-call "Curiosity -> Writing Off-Ramp" package:
 * - Core thread uncovered
 * - 1 opening starter paragraph written in the user's own voice
 * - 2 follow-up writing prompts to keep momentum flowing
 */
export async function synthesizeTalkItOutOffRamp(params: {
  apiKey?: string;
  draftTitle: string;
  draftText: string;
  turns: TalkItOutTurn[];
  goldenLines: TalkItOutGoldenLine[];
}): Promise<TalkItOutOffRamp> {
  const userTurns = params.turns.filter((t) => t.role === 'user').map((t) => t.text.trim()).filter(Boolean);
  const fallbackQuote =
    params.goldenLines[0]?.quote ||
    userTurns[userTurns.length - 1] ||
    params.draftText.trim().slice(0, 180) ||
    `Exploring the real tension inside "${params.draftTitle || 'this reflection'}".`;

  const fallback: TalkItOutOffRamp = {
    coreThread: `Unpacking what matters most beneath "${params.draftTitle || 'your draft'}".`,
    openingParagraph: `${fallbackQuote.replace(/\s+$/, '')} Sitting with that realization changes how the rest of this piece wants to unfold — less as a neat conclusion, and more as an honest test of what happens next.`,
    followUpPrompts: [
      'Write the exact moment or concrete example that first made you notice this tension.',
      'What would someone who disagrees with your sharpest Golden Line argue back in three sentences?',
    ],
  };

  const cleanKey = params.apiKey?.trim();
  if (!cleanKey || params.turns.length === 0) {
    return fallback;
  }

  const transcript = params.turns
    .slice(-20)
    .map((t) => `${t.role === 'user' ? 'Writer' : 'Interviewer'}: ${t.text}`)
    .join('\n');
  const linesBlock = params.goldenLines.map((g, i) => `${i + 1}. "${g.quote}" (${g.whyItMatters})`).join('\n');

  const res = await callGeminiProxyDetailed({
    prompt: `Based on this short Solis "Talk It Out" voice interview, build a crisp Writing Off-Ramp that pulls the writer straight back into writing in THEIR own natural voice (not AI-sounding prose).

DRAFT TITLE: "${params.draftTitle || 'Untitled Draft'}"
PINNED GOLDEN LINES:
${linesBlock || '(none pinned yet)'}

TRANSCRIPT:
${transcript}

Return STRICT JSON only:
{
  "coreThread": "One sharp sentence naming the real idea that emerged.",
  "openingParagraph": "One grounded, natural 3-4 sentence starter paragraph echoing the writer's own phrasing and energy so they can immediately continue typing.",
  "followUpPrompts": [
    "Concrete follow-up writing prompt #1 tied to an unexplored tension from the call",
    "Concrete follow-up writing prompt #2 pushing toward a specific real-world example or counter-view"
  ]
}`,
    systemInstruction:
      'You are a minimalist literary editor turning a spoken brainstorming interview into a crisp, unpretentious writing launchpad in the author’s own voice.',
    responseMimeType: 'application/json',
    thinkingLevel: 'low',
    userApiKey: cleanKey,
  });

  if (!res.ok || !res.data?.text) return fallback;
  try {
    const cleaned = res.data.text
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const parsed = JSON.parse(cleaned) as Partial<TalkItOutOffRamp>;
    return {
      coreThread: parsed.coreThread?.trim() || fallback.coreThread,
      openingParagraph: parsed.openingParagraph?.trim() || fallback.openingParagraph,
      followUpPrompts:
        Array.isArray(parsed.followUpPrompts) && parsed.followUpPrompts.length > 0
          ? parsed.followUpPrompts.map((p) => String(p).trim()).filter(Boolean).slice(0, 3)
          : fallback.followUpPrompts,
    };
  } catch {
    return fallback;
  }
}
