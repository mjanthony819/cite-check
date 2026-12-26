// Model client. Any OpenAI-compatible endpoint works (bring your own key in the
// UI, stored in localStorage only). The default is a keyless public endpoint so
// the live page runs with no setup; it is rate limited, so every call retries,
// backs off, and falls back to the endpoint's plain-text route.
export const DEFAULT_ENDPOINT = 'https://text.pollinations.ai/openai';
export const DEFAULT_PLAIN = 'https://text.pollinations.ai/';

// The public endpoint rate limits bursts, so calls are serialised with a small
// gap and retried with a widening backoff. The UI shows every retry, because
// "the model is busy" is part of the agent's real behaviour.
let queue = Promise.resolve();
function serial(task, gapMs = 400) {
  const run = queue.then(() => task());
  queue = run.then(() => new Promise((r) => setTimeout(r, gapMs)), () => new Promise((r) => setTimeout(r, gapMs)));
  return run;
}

export function makeClient({ endpoint = DEFAULT_ENDPOINT, plain = DEFAULT_PLAIN, apiKey = '', model = 'openai', referrer = 'citecheck', onRetry = () => {} } = {}) {
  let calls = 0;
  let failures = 0;

  async function once(url, body, { timeoutMs, headers }) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        signal: ctl.signal,
        body: JSON.stringify(body),
      });
      const text = await res.text();
      if (!res.ok) {
        const err = new Error(`model HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      return text;
    } finally {
      clearTimeout(timer);
    }
  }

  async function call(messages, { temperature = 0.2, timeoutMs = 60000, tries = 4 } = {}) {
    return serial(() => attemptLoop(messages, { temperature, timeoutMs, tries }));
  }

  async function attemptLoop(messages, { temperature, timeoutMs, tries }) {
    let lastErr = null;
    for (let attempt = 1; attempt <= tries; attempt++) {
      try {
        const headers = {};
        if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
        // Preferred: OpenAI-shaped chat completion.
        const raw = await once(endpoint, { model, messages, temperature, referrer }, { timeoutMs, headers });
        const parsed = safeParse(raw);
        const content = parsed?.choices?.[0]?.message?.content ?? raw;
        if (!content || !String(content).trim()) throw new Error('empty model content');
        calls++;
        return String(content);
      } catch (err) {
        lastErr = err;
        // Fallback: the plain route takes the same messages and answers with text.
        if (!apiKey && (err.status === 402 || err.status === 429 || err.status === 404)) {
          try {
            const raw = await once(plain, { model, messages, temperature, referrer }, { timeoutMs: timeoutMs + 20000, headers: {} });
            if (raw && raw.trim()) { calls++; return raw; }
          } catch (err2) { lastErr = err2; }
        }
        failures++;
        const wait = 1500 * attempt * attempt;
        onRetry({ attempt, tries, status: err.status, message: err.message, wait });
        await new Promise((r) => setTimeout(r, wait));
      }
    }
    throw new Error(`model call failed after ${tries} tries: ${lastErr?.message || 'unknown'}`);
  }

  return { call, stats: () => ({ calls, failures }) };
}

function safeParse(raw) {
  try { return JSON.parse(raw); } catch (_) { return null; }
}

// Models wrap JSON in prose or fences often enough that this has to be a real
// step, not a nicety. Returns null when nothing parseable is present.
export function parseJsonLoose(text) {
  if (!text) return null;
  const s = String(text);
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [];
  if (fenced) candidates.push(fenced[1]);
  candidates.push(s);
  const firstBrace = s.indexOf('{');
  const firstBracket = s.indexOf('[');
  const starts = [firstBrace, firstBracket].filter((i) => i >= 0).sort((a, b) => a - b);
  if (starts.length) {
    const start = starts[0];
    const closer = s[start] === '{' ? '}' : ']';
    const end = s.lastIndexOf(closer);
    if (end > start) candidates.push(s.slice(start, end + 1));
  }
  for (const c of candidates) {
    try { return JSON.parse(c.trim()); } catch (_) { /* keep trying */ }
  }
  return null;
}
