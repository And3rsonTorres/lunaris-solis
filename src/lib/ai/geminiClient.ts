/**
 * Client-side helper for the BYOK /api/gemini proxy.
 * Pure BYOK mode: cloud AI calls require the user's own Google Gemini API key
 * configured in Settings (no server-side shared API key is ever consumed).
 */

export interface GeminiProxyRequest {
  prompt: string;
  systemInstruction?: string;
  /** @deprecated Ignored on Gemini 4 Hydrogen / 3.5 Flash-Lite; use thinkingLevel instead */
  temperature?: number;
  maxOutputTokens?: number;
  responseMimeType?: 'application/json';
  thinkingLevel?: 'low' | 'medium' | 'high';
  /** Opt-in live Google Search grounding via Interactions API */
  enableWebSearch?: boolean;
  userApiKey?: string;
}

export interface GeminiProxyResponse {
  text: string;
  model: string;
  gateway: 'ai-studio' | 'vertex-express';
  engineUsed: 'gemini';
  webSources?: Array<{ title: string; url: string }>;
  webSearchSkipped?: boolean;
}

export async function checkServerGeminiAvailable(): Promise<boolean> {
  // Pure BYOK mode: server never exposes a shared Gemini key
  return false;
}

export interface GeminiProxyResult {
  ok: boolean;
  data?: GeminiProxyResponse;
  error?: string;
  status?: number;
}

export async function callGeminiProxyDetailed(
  req: GeminiProxyRequest
): Promise<GeminiProxyResult> {
  if (typeof window === 'undefined') {
    return { ok: false, error: 'Gemini proxy must be called from the browser.' };
  }

  const trimmedKey = req.userApiKey?.trim() || '';
  if (trimmedKey.length < 20) {
    return { ok: false, status: 401, error: 'Missing or invalid Gemini API key in Settings.' };
  }

  try {
    const res = await fetch('/api/gemini', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...req,
        userApiKey: trimmedKey,
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error:
          typeof data?.error === 'string' && data.error.trim()
            ? data.error.trim()
            : `Gemini proxy returned HTTP ${res.status}.`,
      };
    }

    if (typeof data?.text === 'string' && data.text.trim().length > 0) {
      return {
        ok: true,
        status: res.status,
        data: {
          text: data.text.trim(),
          model: data.model || 'gemini-3.8-flash',
          gateway: data.gateway || 'ai-studio',
          engineUsed: 'gemini',
          ...(Array.isArray(data.webSources) && data.webSources.length > 0
            ? { webSources: data.webSources }
            : {}),
          ...(data.webSearchSkipped ? { webSearchSkipped: true } : {}),
        },
      };
    }
    return { ok: false, status: res.status, error: 'Gemini returned an empty response.' };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Network error calling Gemini proxy.',
    };
  }
}

export async function callGeminiProxy(
  req: GeminiProxyRequest
): Promise<GeminiProxyResponse | null> {
  const result = await callGeminiProxyDetailed(req);
  return result.ok && result.data ? result.data : null;
}

/**
 * Streams token deltas from /api/gemini (SSE) when the caller wants live progressive output.
 */
export async function streamGeminiProxy(
  req: GeminiProxyRequest,
  onDelta: (chunkText: string, accumulated: string) => void,
  signal?: AbortSignal
): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  const trimmedKey = req.userApiKey?.trim() || '';
  if (trimmedKey.length < 20) return null;

  try {
    const res = await fetch('/api/gemini', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...req,
        stream: true,
        userApiKey: trimmedKey,
      }),
      signal,
    });
    if (!res.ok || !res.body) return null;

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let accumulated = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const payload = line.slice(6).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload) as { delta?: string };
          if (typeof parsed.delta === 'string' && parsed.delta) {
            accumulated += parsed.delta;
            onDelta(parsed.delta, accumulated);
          }
        } catch {
          // ignore malformed SSE chunk
        }
      }
    }
    return accumulated.trim() || null;
  } catch {
    return null;
  }
}
