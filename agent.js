// The agent loop. The model decides what to search, the code decides whether
// to believe it: a verdict only counts as "supported" or "contradicted" when
// the quoted sentence is actually present in the evidence the agent fetched.
import { parseJsonLoose } from './model.js';
import { wikiSearch, wikiPage, overlap, selectPassages, titleAffinity, contentWords } from './wikitools.js';

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

export async function extractClaims({ paragraph, client, onEvent = () => {}, maxClaims = 5 }) {
  const sys = 'You split a paragraph into atomic factual claims that can be checked against an encyclopedia, and write a short Wikipedia search query for each. Reply with JSON only.';
  const user = `Paragraph:\n"""${paragraph}"""\n\nReturn {"claims": [{"claim": "<one self-contained sentence, keeping the numbers and names it needs>", "query": "<2 to 6 keywords for Wikipedia>"}]} with at most ${maxClaims} claims. Skip opinions, predictions and anything that is not checkable. If nothing is checkable return {"claims": []}.`;
  onEvent({ type: 'step', label: 'plan', detail: 'splitting the paragraph into checkable claims' });
  const raw = await client.call([{ role: 'system', content: sys }, { role: 'user', content: user }]);
  const parsed = parseJsonLoose(raw);
  if (!parsed || !Array.isArray(parsed.claims)) {
    onEvent({ type: 'gate', label: 'plan unparseable', detail: 'model reply was not JSON; no claims extracted' });
    return [];
  }
  const claims = parsed.claims
    .map((c) => (typeof c === 'string' ? { claim: c, query: '' } : { claim: String(c.claim || '').trim(), query: String(c.query || '').trim() }))
    .filter((c) => c.claim)
    .slice(0, maxClaims);
  onEvent({ type: 'observation', label: `${claims.length} claim(s)`, detail: claims.map((c) => c.query ? `${c.claim} [query: ${c.query}]` : c.claim).join(' | ') });
  return claims;
}

async function proposeQuery({ claim, client, history, onEvent }) {
  const tried = history.map((h) => h.query).filter(Boolean);
  const sys = 'You write short English Wikipedia search queries. Reply with JSON only.';
  const user = `Claim: "${claim}"\n${tried.length ? `Queries already tried (do not repeat): ${tried.map((q) => `"${q}"`).join(', ')}\n` : ''}Return {"query": "..."} - 2 to 6 keywords, no quotes, no punctuation.`;
  const raw = await client.call([{ role: 'system', content: sys }, { role: 'user', content: user }]);
  const parsed = parseJsonLoose(raw);
  let query = parsed?.query ? String(parsed.query).trim() : '';
  if (query && tried.some((q) => norm(q) === norm(query))) {
    // The model repeated itself; widen the query with an unused claim word so the
    // retry is genuinely different rather than the same search again.
    const used = new Set(contentWords(tried.join(' ')));
    const extra = contentWords(claim).find((w) => !used.has(w));
    query = extra ? `${query} ${extra}` : `${query} overview`;
    onEvent({ type: 'gate', label: 'query repeated', detail: `widened to "${query}"` });
  }
  if (!query) {
    onEvent({ type: 'gate', label: 'query unparseable', detail: 'falling back to the claim itself as the query' });
    return claim.split(/\s+/).slice(0, 6).join(' ');
  }
  return query;
}

async function judge({ claim, evidence, client, onEvent }) {
  const sys = 'You are a careful fact checker. You decide from the evidence given, and you answer supported or contradicted when the evidence settles the claim, even if the wording differs. Reply with JSON only.';
  const user = `Claim: "${claim}"\n\nEvidence from Wikipedia article "${evidence.title}":\n"""${evidence.passages || evidence.text.slice(0, 3000)}"""\n\nDecide one verdict.\n- "supported": the evidence states this claim. The wording does not need to match: a sentence that states the same fact in different words, or gives a more precise figure that rounds to the claim's figure, counts as support. Quote the sentence that does it.\n- "contradicted": the evidence states something that cannot both be true with the claim. That includes: the same quantity at the same time with a different value; the same subject placed in a different location; the same event given a different date; the same thing attributed to a different person or organisation. A figure for a different year, a different scope (a national figure does not settle a global claim, a sector does not settle a total) or a different subject is NOT a contradiction.\n- "insufficient": the evidence does not settle it. Use this only when the evidence is about the right topic but genuinely says nothing about the claim's specific figures, dates, places or names. It is not for cases where the evidence states the fact in other words, and not for cases where the evidence points the other way - those are supported and contradicted.\nReturn {"verdict":"...","quote":"<verbatim sentence copied from the evidence>","why":"<one short sentence>"}. The quote must be copied exactly from the evidence text; do not paraphrase it. If you answer supported or contradicted, the quote must be the sentence that carries the claim's own numbers or names.`;
  const raw = await client.call([{ role: 'system', content: sys }, { role: 'user', content: user }]);
  const parsed = parseJsonLoose(raw);
  if (!parsed || !parsed.verdict) {
    onEvent({ type: 'gate', label: 'verdict unparseable', detail: 'treating as insufficient' });
    return { verdict: 'insufficient', quote: '', why: 'model reply was not parseable' };
  }
  const verdict = ['supported', 'contradicted', 'insufficient'].includes(parsed.verdict) ? parsed.verdict : 'insufficient';
  return { verdict, quote: String(parsed.quote || '').trim(), why: String(parsed.why || '').trim() };
}

// Numbers in a claim are the part that most often gets waved through: a quote
// about the same topic but a different figure must not count as support.
function numbersIn(text) {
  return (String(text).match(/\d+(?:[.,]\d+)?/g) || []).map((n) => Number(n.replace(/,/g, '')));
}

const isYear = (n) => Number.isInteger(n) && n >= 1500 && n <= 2200;

function numbersAgree(claim, quote) {
  const want = numbersIn(claim);
  if (!want.length) return true;
  const have = numbersIn(quote);
  if (!have.length) return false;
  const wantValues = want.filter((n) => !isYear(n));
  const haveValues = have.filter((n) => !isYear(n));
  // A shared year is not agreement: "12% in 2023" does not contradict or support
  // "5% in 2023" unless the figures themselves line up.
  if (wantValues.length && !haveValues.length) return false;
  return want.some((w) => have.some((h) => {
    if (h === w) return true;
    if (isYear(w) || isYear(h)) return false;
    return w !== 0 && Math.abs(h - w) / Math.max(Math.abs(w), 1) <= 0.02;
  }));
}

// The gate: a quote that is not in the evidence means the model invented it, so
// the verdict is downgraded no matter how confident the prose sounded.
function quoteIsReal(quote, text) {
  const q = norm(quote);
  if (q.length < 12) return false;
  return norm(text).includes(q);
}

export async function checkClaim({ claim, initialQuery = '', client, onEvent = () => {}, maxAttempts = 3 }) {
  const history = [];
  let best = { verdict: 'insufficient', quote: '', why: 'no evidence was found', source: null };

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let query;
    try {
      // The planning call already wrote a query for this claim, so the first
      // attempt costs no extra model call. Later attempts are the model's own
      // reformulations.
      query = attempt === 1 && initialQuery ? initialQuery : await proposeQuery({ claim, client, history, onEvent });
    } catch (err) {
      onEvent({ type: 'tool', tool: 'model', ok: false, detail: `could not write a query: ${err.message}` });
      return { claim, verdict: 'insufficient', quote: '', why: `the model was unavailable: ${err.message}`, source: null, attempts: attempt };
    }
    onEvent({ type: 'step', label: `attempt ${attempt}: search`, detail: query });

    let hits = [];
    try {
      hits = await wikiSearch({ query, limit: 5 });
      onEvent({ type: 'tool', tool: 'wiki_search', ok: true, detail: `${hits.length} hit(s): ${hits.slice(0, 3).map((h) => h.title).join(', ') || 'none'}` });
    } catch (err) {
      onEvent({ type: 'tool', tool: 'wiki_search', ok: false, detail: err.message });
      history.push({ query, note: `tool failed: ${err.message}` });
      continue;
    }
    if (!hits.length) {
      onEvent({ type: 'gate', label: 'empty result', detail: 'no article matched; the agent will reformulate' });
      history.push({ query, note: 'no hits' });
      continue;
    }

    let evidence = null;
    let bestScore = 0;
    for (const hit of hits.slice(0, 4)) {
      try {
        const page = await wikiPage({ title: hit.title });
        const score = 0.45 * overlap(claim, page.text) + 0.55 * titleAffinity(claim, page.title);
        onEvent({ type: 'tool', tool: 'wiki_page', ok: true, detail: `"${page.title}" - ${page.text.length} chars, relevance ${(score * 100).toFixed(0)}%` });
        if (score >= 0.15 && score > bestScore) {
          bestScore = score;
          evidence = { title: page.title, text: page.text, passages: selectPassages(claim, page.text) };
        }
      } catch (err) {
        onEvent({ type: 'tool', tool: 'wiki_page', ok: false, detail: err.message });
      }
    }
    if (evidence) onEvent({ type: 'observation', label: 'evidence', detail: `using ${evidence.passages.length} chars from "${evidence.title}"` });

    if (!evidence) {
      history.push({ query, note: 'no usable page' });
      continue;
    }

    let verdict;
    try {
      verdict = await judge({ claim, evidence, client, onEvent });
    } catch (err) {
      onEvent({ type: 'tool', tool: 'model', ok: false, detail: `could not judge: ${err.message}` });
      return { claim, verdict: 'insufficient', quote: '', why: `the model was unavailable: ${err.message}`, source: { title: evidence.title, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(evidence.title.replace(/ /g, '_'))}` }, attempts: attempt };
    }
    const real = quoteIsReal(verdict.quote, evidence.text);
    if ((verdict.verdict === 'supported' || verdict.verdict === 'contradicted') && !real) {
      onEvent({ type: 'gate', label: 'quote not in evidence', detail: 'the quoted sentence was not found in the article, so the verdict is downgraded' });
      verdict.verdict = 'insufficient';
      verdict.why = 'the model quoted something that is not in the source';
    } else if (real) {
      onEvent({ type: 'gate', label: 'quote verified', detail: 'the quoted sentence is present in the article' });
      if (verdict.verdict === 'contradicted' && !numbersAgree(claim, verdict.quote)) {
        onEvent({ type: 'gate', label: 'numbers do not match', detail: 'a contradiction has to carry the claim\'s own figures, so the verdict is downgraded' });
        verdict.verdict = 'insufficient';
        verdict.why = 'the quoted sentence is real but does not carry the claim\'s figures, so it does not contradict it';
      }
    }

    best = { ...verdict, source: { title: evidence.title, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(evidence.title.replace(/ /g, '_'))}` } };
    if (verdict.verdict !== 'insufficient') return { claim, ...best, attempts: attempt };

    history.push({ query, note: 'verdict insufficient' });
    if (attempt < maxAttempts) onEvent({ type: 'step', label: 'repair', detail: 'insufficient evidence, so the agent reformulates the search' });
  }
  return { claim, ...best, attempts: maxAttempts };
}

export async function runCheck({ paragraph, client, onEvent = () => {}, maxClaims = 5 }) {
  const started = performance.now();
  const claims = await extractClaims({ paragraph, client, onEvent, maxClaims });
  const results = [];
  for (const item of claims) {
    const claim = item.claim;
    onEvent({ type: 'claim-start', detail: claim });
    let result;
    try {
      result = await checkClaim({ claim, initialQuery: item.query, client, onEvent });
    } catch (err) {
      onEvent({ type: 'tool', tool: 'agent', ok: false, detail: `claim abandoned: ${err.message}` });
      result = { claim, verdict: 'insufficient', quote: '', why: `the check could not finish: ${err.message}`, source: null, attempts: 0 };
    }
    results.push(result);
    onEvent({ type: 'verdict', detail: `${result.verdict}: ${claim}` });
  }
  const counts = results.reduce((acc, r) => (acc[r.verdict] = (acc[r.verdict] || 0) + 1, acc), {});
  return { claims, results, counts, ms: Math.round(performance.now() - started) };
}
