import { NextRequest, NextResponse } from 'next/server';
import { GoogleGenAI } from '@google/genai';
import {
  applyApiSecurityHeaders,
  checkRateLimit,
  enforceFetchMetadata,
  getClientIp,
  validateByokGeminiKey,
} from '@/lib/security/apiGuard';

export const maxDuration = 60;

const MODEL_CANDIDATES = [
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
] as const;

type ThinkingLevel = 'low' | 'medium' | 'high';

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
  if (/timeout|timed out|ETIMEDOUT|AbortError/i.test(msg)) return 504;
  return 502;
}

function sanitizeUpstreamError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  return raw
    .replace(/AIzaSy[0-9A-Za-z_-]{10,}/g, '[REDACTED_KEY]')
    .replace(/key=[0-9A-Za-z_-]+/gi, 'key=[REDACTED]')
    .slice(0, 220);
}

export async function GET(request: NextRequest) {
  const blocked = enforceFetchMetadata(request);
  if (blocked) return blocked;

  // Pure BYOK mode: never expose or consume a server-held GEMINI_API_KEY
  return applyApiSecurityHeaders(
    NextResponse.json({
      configured: false,
      mode: 'byok',
      model: MODEL_CANDIDATES[0],
      api: 'interactions-v1',
    })
  );
}

export async function POST(request: NextRequest) {
  const blocked = enforceFetchMetadata(request);
  if (blocked) return blocked;

  const ip = getClientIp(request);
  const limit = checkRateLimit('gemini-text', ip, 40, 60 * 1000);
  if (!limit.allowed) {
    const res = NextResponse.json(
      { error: 'Rate limit exceeded. Please wait a moment and try again.' },
      { status: 429 }
    );
    res.headers.set('Retry-After', String(limit.retryAfterSec));
    return applyApiSecurityHeaders(res);
  }

  try {
    const body = await request.json();
    const activeKey = validateByokGeminiKey(body?.userApiKey);
    if (!activeKey) {
      return applyApiSecurityHeaders(
        NextResponse.json(
          { error: 'BYOK mode: Add your personal Google Gemini API key in Settings to use cloud AI features.' },
          { status: 401 }
        )
      );
    }

    const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
    const systemInstruction =
      typeof body?.systemInstruction === 'string' ? body.systemInstruction.trim().slice(0, 8_000) : '';
    const wantsJson = body?.responseMimeType === 'application/json';
    const wantsStream = body?.stream === true && !wantsJson;
    const enableWebSearch = body?.enableWebSearch === true;
    const rawLevel = body?.thinkingLevel;
    const thinkingLevel: ThinkingLevel =
      rawLevel === 'low' || rawLevel === 'medium' || rawLevel === 'high' ? rawLevel : 'low';

    if (!prompt) {
      return applyApiSecurityHeaders(
        NextResponse.json({ error: 'Prompt is required.' }, { status: 400 })
      );
    }
    if (prompt.length > 48_000) {
      return applyApiSecurityHeaders(
        NextResponse.json({ error: 'Prompt exceeds 48,000 character limit.' }, { status: 413 })
      );
    }

    const ai = new GoogleGenAI({
      apiKey: activeKey,
      httpOptions: { timeout: 50_000 },
    });

    // Optional SSE streaming path for progressive answers (e.g. Ask-Book AI)
    if (wantsStream) {
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        async start(controller) {
          try {
            const events = await ai.interactions.create({
              model: MODEL_CANDIDATES[0],
              input: prompt,
              ...(systemInstruction ? { system_instruction: systemInstruction } : {}),
              ...(enableWebSearch ? { tools: [{ type: 'google_search' as const }] } : {}),
              generation_config: {
                thinking_level: thinkingLevel,
                max_output_tokens: 32_768,
              },
              store: false,
              stream: true,
            });
            for await (const ev of events) {
              const e = ev as { event_type?: string; delta?: { type?: string; text?: string } };
              if (
                (e.event_type === 'step.delta' || e.event_type === 'content.delta') &&
                e.delta?.type === 'text' &&
                e.delta.text
              ) {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify({ delta: e.delta.text })}\n\n`));
              }
            }
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          } catch (err) {
            const msg = sanitizeUpstreamError(err) || 'Stream error';
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: msg })}\n\n`));
          } finally {
            controller.close();
          }
        },
      });
      return new NextResponse(stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          'Cross-Origin-Resource-Policy': 'same-origin',
          'Vary': 'Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site',
        },
      });
    }

    const extractWebSources = (items: unknown): Array<{ title: string; url: string }> => {
      if (!Array.isArray(items)) return [];
      const seen = new Set<string>();
      const found: Array<{ title: string; url: string }> = [];
      const pushUrl = (rawUrl: unknown, rawTitle: unknown) => {
        if (typeof rawUrl !== 'string' || !/^https:\/\//i.test(rawUrl.trim())) return;
        const cleanUrl = rawUrl.trim();
        if (seen.has(cleanUrl) || found.length >= 8) return;
        seen.add(cleanUrl);
        let fallbackTitle = cleanUrl;
        try {
          fallbackTitle = new URL(cleanUrl).hostname.replace(/^www\./, '');
        } catch {
          // ignore
        }
        const title =
          typeof rawTitle === 'string' && rawTitle.trim().length > 0
            ? rawTitle.trim().slice(0, 120)
            : fallbackTitle;
        found.push({ title, url: cleanUrl });
      };

      const scanAnnotations = (annotations: unknown) => {
        if (!Array.isArray(annotations)) return;
        for (const ann of annotations) {
          if (ann && typeof ann === 'object') {
            const a = ann as Record<string, unknown>;
            pushUrl(a.url || a.uri, a.title);
          }
        }
      };

      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        scanAnnotations(rec.annotations);
        // May 2026+ Interactions API steps schema: step.content[].annotations
        if (Array.isArray(rec.content)) {
          for (const part of rec.content) {
            if (part && typeof part === 'object') {
              scanAnnotations((part as Record<string, unknown>).annotations);
            }
          }
        }
        if (rec.type === 'google_search_result' && Array.isArray(rec.result)) {
          for (const r of rec.result) {
            if (r && typeof r === 'object') {
              const resRec = r as Record<string, unknown>;
              pushUrl(resRec.url || resRec.uri, resRec.title);
            }
          }
        }
      }
      return found;
    };

    // Standard Interactions API call (no deprecated temperature/top_p/top_k; store: false for Pure BYOK privacy)
    // Strict wall-clock budget (46s total across attempts) so Vercel never terminates with a raw 504.
    const startedAt = Date.now();
    const TOTAL_DEADLINE_MS = 46_000;
    const getRemainingMs = () => Math.max(0, TOTAL_DEADLINE_MS - (Date.now() - startedAt));

    let lastStatus = 502;
    let lastErrorDetail = '';
    let searchFallbackTriggered = false;

    const runInteraction = async (model: string, withSearch: boolean) => {
      const rem = getRemainingMs();
      if (rem < 5_000) {
        throw new Error('Request timeout budget exhausted before fallback attempt.');
      }
      const attemptTimeout = Math.min(withSearch ? 24_000 : 22_000, rem - 1_500);
      const attemptAi = new GoogleGenAI({
        apiKey: activeKey,
        httpOptions: { timeout: Math.max(6_000, attemptTimeout) },
      });

      const interaction = await attemptAi.interactions.create({
        model,
        input: wantsJson
          ? `${prompt}\n\nRespond with valid JSON only (no markdown fences, no commentary outside JSON).`
          : prompt,
        ...(systemInstruction ? { system_instruction: systemInstruction } : {}),
        ...(withSearch ? { tools: [{ type: 'google_search' as const }] } : {}),
        generation_config: {
          thinking_level: thinkingLevel,
          max_output_tokens: 32_768,
        },
        store: false,
      });

      const text = (interaction.output_text || '').trim();
      if (!text) return null;

      const rawInteraction = interaction as unknown as {
        steps?: unknown;
        outputs?: unknown;
        response?: { steps?: unknown; outputs?: unknown };
      };
      const webSources = withSearch
        ? extractWebSources([
            ...(Array.isArray(rawInteraction.steps) ? rawInteraction.steps : []),
            ...(Array.isArray(rawInteraction.outputs) ? rawInteraction.outputs : []),
            ...(Array.isArray(rawInteraction.response?.steps) ? rawInteraction.response.steps : []),
            ...(Array.isArray(rawInteraction.response?.outputs) ? rawInteraction.response.outputs : []),
          ])
        : [];
      return { text, webSources };
    };

    for (const model of MODEL_CANDIDATES) {
      if (getRemainingMs() < 6_000) {
        lastStatus = 504;
        break;
      }
      const tryWithSearch = enableWebSearch && !searchFallbackTriggered;
      try {
        const result = await runInteraction(model, tryWithSearch);
        if (result) {
          return applyApiSecurityHeaders(
            NextResponse.json({
              text: result.text,
              model,
              gateway: 'ai-studio',
              engineUsed: 'gemini',
              ...(result.webSources.length > 0 ? { webSources: result.webSources } : {}),
              ...(searchFallbackTriggered ? { webSearchSkipped: true } : {}),
            })
          );
        }
      } catch (err) {
        lastStatus = extractHttpStatus(err);
        lastErrorDetail = sanitizeUpstreamError(err);

        // Google AI Studio Free Tier returns 429 RESOURCE_EXHAUSTED (or 403) when google_search
        // grounding is enabled on Gemini 3+ models — automatically retry the same model WITHOUT
        // google_search so the request still succeeds cleanly.
        if (
          tryWithSearch &&
          (lastStatus === 429 || lastStatus === 403 || lastStatus === 400 || lastStatus === 504) &&
          getRemainingMs() >= 8_000
        ) {
          searchFallbackTriggered = true;
          try {
            const retryNoSearch = await runInteraction(model, false);
            if (retryNoSearch) {
              return applyApiSecurityHeaders(
                NextResponse.json({
                  text: retryNoSearch.text,
                  model,
                  gateway: 'ai-studio',
                  engineUsed: 'gemini',
                  webSearchSkipped: true,
                })
              );
            }
          } catch (retryErr) {
            lastStatus = extractHttpStatus(retryErr);
            lastErrorDetail = sanitizeUpstreamError(retryErr);
          }
        }

        // Only short-circuit immediately on 401 (invalid API key).
        // On 429 (per-model quota), 403 (tier-gated model), 404, 5xx: try next model's separate quota bucket!
        if (lastStatus === 401) {
          break;
        }
      }
    }

    const clientStatus =
      lastStatus === 401 || lastStatus === 403 || lastStatus === 429 || lastStatus === 504
        ? lastStatus
        : 502;
    return applyApiSecurityHeaders(
      NextResponse.json(
        {
          error:
            clientStatus === 401
              ? 'Your Gemini API key was rejected upstream (401). Verify the key in Settings.'
              : clientStatus === 403
              ? `Gemini API denied access (403) across available models. Check your key permissions in Google AI Studio.${lastErrorDetail ? ` (${lastErrorDetail})` : ''}`
              : clientStatus === 429
              ? `Gemini API quota/rate limit reached across available models (429). Wait ~60 seconds and retry, or check usage in Google AI Studio.${lastErrorDetail ? ` (${lastErrorDetail})` : ''}`
              : clientStatus === 504
              ? 'Gemini took too long to respond (timeout). Please retry.'
              : `Gemini upstream request failed.${lastErrorDetail ? ` (${lastErrorDetail})` : ''}`,
        },
        { status: clientStatus }
      )
    );
  } catch (err) {
    console.error('/api/gemini POST error:', err);
    return applyApiSecurityHeaders(
      NextResponse.json({ error: 'Unexpected AI request error.' }, { status: 500 })
    );
  }
}
