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

async function callGeminiDirectBrowser(
  req: GeminiProxyRequest,
  apiKey: string
): Promise<GeminiProxyResult> {
  const models = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'] as const;
  const wantsJson = req.responseMimeType === 'application/json';
  const inputText = wantsJson
    ? `${req.prompt}\n\nRespond with valid JSON only (no markdown fences, no commentary outside JSON).`
    : req.prompt;

  let lastStatus = 502;
  let lastError = 'Direct Gemini browser fallback failed.';
  let skipSearch = false;

  for (const model of models) {
    const withSearch = Boolean(req.enableWebSearch && !skipSearch);
    try {
      const payload: Record<string, unknown> = {
        model,
        input: inputText,
        generation_config: {
          thinking_level: req.thinkingLevel || 'low',
          max_output_tokens: 32_768,
        },
        store: false,
      };
      if (req.systemInstruction?.trim()) {
        payload.system_instruction = req.systemInstruction.trim().slice(0, 8_000);
      }
      if (withSearch) {
        payload.tools = [{ type: 'google_search' }];
      }

      const res = await fetch('https://generativelanguage.googleapis.com/v1/interactions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(payload),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        lastStatus = res.status;
        lastError =
          (data as { error?: { message?: string } })?.error?.message ||
          `Gemini returned HTTP ${res.status}.`;
        if (withSearch && (res.status === 429 || res.status === 403 || res.status === 400)) {
          skipSearch = true;
        }
        if (res.status === 401) break;
        continue;
      }

      // Extract text from steps[] (May 2026+ schema) or outputs[]
      const steps = Array.isArray((data as { steps?: unknown }).steps)
        ? ((data as { steps: unknown[] }).steps)
        : Array.isArray((data as { outputs?: unknown }).outputs)
          ? ((data as { outputs: unknown[] }).outputs)
          : [];
      const textParts: string[] = [];
      const webSources: Array<{ title: string; url: string }> = [];
      const seenUrls = new Set<string>();

      for (const s of steps) {
        if (!s || typeof s !== 'object') continue;
        const rec = s as Record<string, unknown>;
        if (typeof rec.text === 'string' && rec.type === 'text') {
          textParts.push(rec.text);
        }
        if (Array.isArray(rec.content)) {
          for (const part of rec.content) {
            if (!part || typeof part !== 'object') continue;
            const p = part as Record<string, unknown>;
            if (p.type === 'text' && typeof p.text === 'string') {
              textParts.push(p.text);
            }
            if (Array.isArray(p.annotations)) {
              for (const ann of p.annotations) {
                if (!ann || typeof ann !== 'object') continue;
                const a = ann as Record<string, unknown>;
                const u = typeof a.url === 'string' ? a.url.trim() : '';
                if (/^https:\/\//i.test(u) && !seenUrls.has(u) && webSources.length < 8) {
                  seenUrls.add(u);
                  webSources.push({
                    title: typeof a.title === 'string' && a.title.trim() ? a.title.trim() : u,
                    url: u,
                  });
                }
              }
            }
          }
        }
      }

      const combined = textParts.join('\n').trim();
      if (combined) {
        return {
          ok: true,
          status: 200,
          data: {
            text: combined,
            model,
            gateway: 'ai-studio',
            engineUsed: 'gemini',
            ...(webSources.length > 0 ? { webSources } : {}),
            ...(skipSearch ? { webSearchSkipped: true } : {}),
          },
        };
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : lastError;
    }
  }

  return { ok: false, status: lastStatus, error: lastError };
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

    // If Vercel serverless timed out (504), retry direct browser -> Google API (no 60s serverless ceiling!)
    if (res.status === 504) {
      return callGeminiDirectBrowser(req, trimmedKey);
    }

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
