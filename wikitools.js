// Tools the agent can call. Every one of them can fail: the agent loop has to
// treat a timeout, an empty result and an irrelevant result as different things.
const WIKI = 'https://en.wikipedia.org/w/api.php';

// Wikipedia rate limits bursts (429) and occasionally 5xxs; the agent treats a
// transient tool failure as something to wait out once before giving up.
// Wikipedia throttles bursts harder than anything else the agent touches, so
// requests are spaced and 429s back off hard rather than immediately.
let lastRequestAt = 0;
async function pace(minGapMs = 350) {
  const wait = Math.max(0, lastRequestAt + minGapMs - Date.now());
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastRequestAt = Date.now();
}

// Wikipedia throttles unidentified clients (429 from its edge proxy). Browsers
// send their own User-Agent and refuse to let script set one; Node does not, so
// the Node path identifies itself.
const USER_AGENT = 'CiteCheck/1.0 (hackathon project; https://github.com/mjanthony819/cite-check)';

async function getJson(url, timeoutMs = 15000, tries = 4) {
  let lastErr = null;
  for (let attempt = 1; attempt <= tries; attempt++) {
    await pace();
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const headers = typeof window === 'undefined' ? { 'User-Agent': USER_AGENT, 'Api-User-Agent': USER_AGENT } : {};
      const res = await fetch(url, { signal: ctl.signal, headers });
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(`HTTP ${res.status}`);
        if (attempt < tries) { await new Promise((r) => setTimeout(r, 3000 * attempt)); continue; }
        throw lastErr;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < tries) await new Promise((r) => setTimeout(r, 3000 * attempt));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error('request failed');
}

export const toolSpecs = [
  { name: 'wiki_search', args: { query: 'string', limit: 'number 1-8' },
    describe: 'Search English Wikipedia. Returns titles and snippets.' },
  { name: 'wiki_page', args: { title: 'string' },
    describe: 'Fetch the plain-text extract of one Wikipedia article by exact title.' },
];

export async function wikiSearch({ query, limit = 5 }) {
  if (!query || !query.trim()) throw new Error('empty query');
  const url = `${WIKI}?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=${limit}&format=json&origin=*`;
  const data = await getJson(url);
  const hits = data?.query?.search || [];
  return hits.map((h) => ({
    title: h.title,
    snippet: String(h.snippet || '').replace(/<[^>]+>/g, ''),
    words: h.wordcount,
  }));
}

export async function wikiPage({ title }) {
  if (!title || !title.trim()) throw new Error('empty title');
  const url = `${WIKI}?action=query&prop=extracts&explaintext=1&redirects=1&titles=${encodeURIComponent(title)}&format=json&origin=*`;
  const data = await getJson(url);
  const pages = data?.query?.pages || {};
  const first = Object.values(pages)[0];
  if (!first || first.missing !== undefined) throw new Error(`no article titled "${title}"`);
  const text = String(first.extract || '');
  if (!text.trim()) throw new Error(`article "${first.title}" has no extract`);
  return { title: first.title, text };
}

// Relevance is the agent's own cheap check before it spends a model call on
// obviously junk evidence: overlap between claim content words and the page.
const STOP = new Set('the a an and or of to in on for by with at from is are was were be been that this it its as not no than then so such which who whom whose what when where why how'.split(' '));
export function contentWords(s) {
  return String(s || '').toLowerCase().match(/[a-z0-9][a-z0-9%.\-]*/g)?.filter((w) => w.length > 2 && !STOP.has(w)) || [];
}
export function overlap(claim, text) {
  const c = new Set(contentWords(claim));
  const t = new Set(contentWords(text).slice(0, 4000));
  if (!c.size) return 0;
  let hit = 0;
  for (const w of c) if (t.has(w)) hit++;
  return hit / c.size;
}

// Picking the passages worth showing the model: a full Wikipedia article is
// mostly irrelevant to one claim, and a model handed 30k characters drifts.
export function selectPassages(claim, text, maxChars = 3000) {
  const paras = String(text || '').split(/\n{2,}/).map((p) => p.trim()).filter((p) => p.length > 60);
  // The lead paragraph almost always carries the article's core fact (what it
  // is, where it is), and a claim's own words rarely overlap with it, so it is
  // always included rather than left to the ranking.
  const lead = paras[0] || '';
  const words = new Set(contentWords(claim));
  const scored = paras.map((p) => {
    const pw = new Set(contentWords(p));
    let hit = 0;
    for (const w of words) if (pw.has(w)) hit++;
    return { p, score: words.size ? hit / words.size : 0 };
  }).sort((a, b) => b.score - a.score);
  const out = [];
  let used = 0;
  if (lead) { out.push(lead); used += lead.length; }
  for (const { p } of scored) {
    if (p === lead) continue;
    if (used + p.length > maxChars) continue;
    out.push(p);
    used += p.length;
    if (used >= maxChars * 0.8) break;
  }
  return out.length ? out.join('\n\n') : String(text || '').slice(0, maxChars);
}

export function titleAffinity(claim, title) {
  const c = new Set(contentWords(claim));
  const t = contentWords(title);
  if (!t.length || !c.size) return 0;
  let hit = 0;
  for (const w of t) if (c.has(w)) hit++;
  return hit / t.length;
}
