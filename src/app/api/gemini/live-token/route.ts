import { NextRequest, NextResponse } from 'next/server';
import { GoogleGenAI } from '@google/genai';
import {
  applyApiSecurityHeaders,
  checkRateLimit,
  enforceFetchMetadata,
  getClientIp,
  validateByokGeminiKey,
} from '@/lib/security/apiGuard';

export const maxDuration = 30;

const WEBRTC_LIVE_MODELS = [
  { model: 'gemini-live-duplex-1', thinkingLevel: 'medium' as const },
  { model: 'gemini-live-1', thinkingLevel: 'low' as const },
] as const;

const FREE_TIER_WS_MODEL = 'gemini-4-live';

const ALLOWED_INTERVIEWER_VOICES = new Set([
  'Sulafat',
  'Charon',
  'Aoede',
  'Orus',
  'Algenib',
  'Vindemiatrix',
  'Kore',
  'Puck',
  'Fola',
]);

function extractHttpStatus(err: unknown): number {
  if (err && typeof err === 'object') {
    const rec = err as { status?: number; statusCode?: number; code?: number };
    const code = rec.status ?? rec.statusCode ?? rec.code;
    if (typeof code === 'number' && code >= 400 && code < 600) return code;
  }
  const msg = err instanceof Error ? err.message : String(err || '');
  if (/\b401\b|API_KEY_INVALID|UNAUTHENTICATED/i.test(msg)) return 401;
  if (/\b403\b|PERMISSION_DENIED/i.test(msg)) return 403;
  if (/\b404\b|NOT_FOUND/i.test(msg)) return 404;
  if (/\b429\b|RESOURCE_EXHAUSTED|RATE_LIMIT/i.test(msg)) return 429;
  return 502;
}

function sanitizeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  return raw
    .replace(/AIzaSy[0-9A-Za-z_-]{10,}/g, '[REDACTED_KEY]')
    .replace(/key=[0-9A-Za-z_-]+/gi, 'key=[REDACTED]')
    .slice(0, 260);
}

/**
 * Pure BYOK Ephemeral Auth Token minter for Solis "Talk It Out" Live Voice sessions.
 *
 * 1. Tries Paid-Tier Live Interactions WebRTC (`gemini-live-duplex-1` -> `gemini-live-1`)
 *    creating a short-lived interaction-scoped `auth_token` (12-min hard expiry).
 * 2. On Free-Tier 403/404/429, seamlessly falls back to minting a single-use `v1alpha`
 *    ephemeral token for Free-Tier `gemini-4-live` over BidiGenerateContent WebSocket.
 *
 * Never consumes server API keys and never returns the caller's raw `AIza...` key.
 */
export async function POST(request: NextRequest) {
  const blocked = enforceFetchMetadata(request);
  if (blocked) return blocked;

  const ip = getClientIp(request);
  const rl = checkRateLimit('gemini-live-token', ip, 20, 60_000);
  if (!rl.allowed) {
    return applyApiSecurityHeaders(
      NextResponse.json(
        { error: 'Too many live voice token requests. Wait a moment before starting a new session.' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } }
      )
    );
  }

  try {
    const body = await request.json();
    const {
      userApiKey,
      systemInstruction,
      voice,
      preferWebSocket,
    } = body as {
      userApiKey?: string;
      systemInstruction?: string;
      voice?: string;
      preferWebSocket?: boolean;
    };

    const activeKey = validateByokGeminiKey(userApiKey);
    if (!activeKey) {
      return applyApiSecurityHeaders(
        NextResponse.json(
          { error: 'BYOK mode: Add your personal Google Gemini API key in Settings to start a Talk It Out live session.' },
          { status: 401 }
        )
      );
    }
    const safeVoice =
      typeof voice === 'string' && ALLOWED_INTERVIEWER_VOICES.has(voice.trim())
        ? voice.trim()
        : 'Sulafat';
    const safeInstruction =
      typeof systemInstruction === 'string' && systemInstruction.trim()
        ? systemInstruction.trim().slice(0, 12_000)
        : 'You are a warm literary podcast interviewer helping a writer uncover their best ideas.';

    const expireIso = new Date(Date.now() + 12 * 60 * 1000).toISOString();
    const newSessionExpireIso = new Date(Date.now() + 2 * 60 * 1000).toISOString();

    let lastStatus = 502;
    let lastDetail = '';

    // 1. Paid-Tier Path: Live Interactions WebRTC (`gemini-live-duplex-1` -> `gemini-live-1`)
    if (!preferWebSocket) {
      const aiBeta = new GoogleGenAI({
        apiKey: activeKey,
        httpOptions: { apiVersion: 'v1beta', timeout: 14_000 },
      });

      const pinGoldenLineTool = {
        type: 'function',
        name: 'pin_golden_line',
        description:
          'Silently save one vivid, original phrase or realization the writer just spoke aloud into their live Golden Lines tray without interrupting the conversation.',
        parameters: {
          type: 'object',
          properties: {
            quote: {
              type: 'string',
              description: 'The writer’s sharpest exact or lightly cleaned spoken sentence (8–35 words).',
            },
            why_it_matters: {
              type: 'string',
              description: 'Short 6–14 word note on why this phrase is a strong writing seed.',
            },
          },
          required: ['quote', 'why_it_matters'],
        },
      };

      for (const candidate of WEBRTC_LIVE_MODELS) {
        try {
          const interaction = await (
            aiBeta.interactions.create as unknown as (
              params: Record<string, unknown>
            ) => Promise<{ id?: string }>
          )({
            model: candidate.model,
            system_instruction: safeInstruction,
            generation_config: {
              speech_config: [{ voice: safeVoice, language: 'en-US' }],
              thinking_level: candidate.thinkingLevel,
            },
            tools: [pinGoldenLineTool],
            store: false,
          });

          if (!interaction?.id) continue;

          const tokenRes = await aiBeta.interactions.authTokens.create(interaction.id, {
            expire_time: expireIso,
          });
          const authToken = tokenRes?.auth_token;
          if (authToken) {
            return applyApiSecurityHeaders(
              NextResponse.json({
                transport: 'webrtc',
                model: candidate.model,
                interactionId: interaction.id,
                authToken,
                voice: safeVoice,
                expiresAt: tokenRes.expires_at || expireIso,
              })
            );
          }
        } catch (err) {
          lastStatus = extractHttpStatus(err);
          lastDetail = sanitizeError(err);
          if (lastStatus === 401) break;
          // 403 / 404 / 429 / 400 on Paid-Tier Duplex/Live 1 -> continue to next model or Free-Tier WS fallback
        }
      }
    }

    if (lastStatus === 401) {
      return applyApiSecurityHeaders(
        NextResponse.json(
          { error: 'Invalid Gemini API key. Check your BYOK key in Settings.' },
          { status: 401 }
        )
      );
    }

    // 2. Free-Tier & Universal Fallback Path: v1alpha Ephemeral Token for `gemini-4-live` WebSocket
    try {
      const aiAlpha = new GoogleGenAI({
        apiKey: activeKey,
        httpOptions: { apiVersion: 'v1alpha', timeout: 14_000 },
      });

      const tokenRes = await aiAlpha.authTokens.create({
        config: {
          uses: 1,
          expireTime: expireIso,
          newSessionExpireTime: newSessionExpireIso,
        },
      });

      if (tokenRes?.name) {
        return applyApiSecurityHeaders(
          NextResponse.json({
            transport: 'websocket',
            model: FREE_TIER_WS_MODEL,
            authToken: tokenRes.name,
            voice: safeVoice,
            expiresAt: tokenRes.expireTime || expireIso,
            fallbackNote: lastDetail
              ? 'Connected via Free-Tier Gemini 4 Live WebSocket.'
              : undefined,
          })
        );
      }
    } catch (wsErr) {
      lastStatus = extractHttpStatus(wsErr);
      lastDetail = sanitizeError(wsErr) || lastDetail;
    }

    return applyApiSecurityHeaders(
      NextResponse.json(
        {
          error:
            lastStatus === 401
              ? 'Invalid Gemini API key. Check your BYOK key in Settings.'
              : `Could not start a live voice session (${lastDetail || 'Gemini Live API unavailable'}). You can switch to Quiet Text Interviewer right below.`,
        },
        { status: lastStatus === 401 ? 401 : 502 }
      )
    );
  } catch (err) {
    return applyApiSecurityHeaders(
      NextResponse.json(
        { error: sanitizeError(err) || 'Failed to mint live voice session token.' },
        { status: 500 }
      )
    );
  }
}
