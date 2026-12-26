import { runCheck } from './agent.js';
import { makeClient, DEFAULT_ENDPOINT } from './model.js';

const $ = (id) => document.getElementById(id);
const paragraphEl = $('paragraph');
const traceEl = $('trace');
const cardsEl = $('cards');
const summaryEl = $('summary');
const statusEl = $('status');
const runBtn = $('run');
const replayBtn = $('replay');

const EXAMPLE = "India is the world's most populous country. The Eiffel Tower stands in Berlin. Solar power supplied about 5% of global electricity in 2023.";

const settings = loadSettings();
paragraphEl.value = EXAMPLE;
$('endpoint').value = settings.endpoint || '';
$('model').value = settings.model || '';
$('apikey').value = settings.apiKey || '';

function loadSettings() {
  try { return JSON.parse(localStorage.getItem('citecheck.settings') || '{}'); } catch (_) { return {}; }
}
$('saveSettings').addEventListener('click', () => {
  const s = { endpoint: $('endpoint').value.trim(), model: $('model').value.trim(), apiKey: $('apikey').value };
  localStorage.setItem('citecheck.settings', JSON.stringify(s));
  setStatus('settings saved', '');
});

function setStatus(text, cls = '') {
  statusEl.textContent = text;
  statusEl.className = `status ${cls}`.trim();
}

function clearOutput() {
  traceEl.innerHTML = '';
  cardsEl.innerHTML = '';
  summaryEl.textContent = '';
}

function addTrace(ev) {
  const li = document.createElement('li');
  const kind = ev.type === 'tool' ? (ev.ok === false ? 'err' : 'tool') : ev.type === 'gate' ? 'gate' : ev.type === 'step' ? 'step' : 'obs';
  const kindLabel = ev.type === 'tool' ? (ev.ok === false ? 'tool failed' : 'tool') : ev.type;
  li.innerHTML = `<span class="kind ${kind}">${escapeHtml(kindLabel)}</span>
    <span class="detail">${ev.label ? `<span class="label">${escapeHtml(ev.label)}</span> ` : ''}${escapeHtml(ev.detail || '')}</span>`;
  traceEl.appendChild(li);
  traceEl.parentElement.scrollTop = traceEl.parentElement.scrollHeight;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderResult(out) {
  const { counts = {}, results = [], ms = 0 } = out;
  summaryEl.textContent = `${results.length} claim(s): ${counts.supported || 0} supported, ${counts.contradicted || 0} contradicted, ${counts.insufficient || 0} not settled. ${(ms / 1000).toFixed(1)}s.`;
  cardsEl.innerHTML = '';
  for (const r of results) {
    const card = document.createElement('article');
    card.className = 'card';
    const src = r.source ? `<a href="${escapeHtml(r.source.url)}" target="_blank" rel="noopener">${escapeHtml(r.source.title)}</a>` : 'no source';
    card.innerHTML = `
      <span class="badge ${escapeHtml(r.verdict)}">${escapeHtml(r.verdict)}</span>
      <h3>${escapeHtml(r.claim)}</h3>
      ${r.quote ? `<p class="quote">&ldquo;${escapeHtml(r.quote)}&rdquo;</p>` : ''}
      <p class="why">${escapeHtml(r.why || '')} ${r.attempts ? `&middot; ${r.attempts} search attempt(s)` : ''} &middot; ${src}</p>`;
    cardsEl.appendChild(card);
  }
}

async function run() {
  const paragraph = paragraphEl.value.trim();
  if (!paragraph) { setStatus('nothing to check', 'err'); return; }
  clearOutput();
  runBtn.disabled = true;
  setStatus('working', 'busy');
  const client = makeClient({
    endpoint: settings.endpoint || DEFAULT_ENDPOINT,
    apiKey: settings.apiKey || '',
    model: settings.model || 'openai',
    onRetry: (r) => addTrace({ type: 'gate', label: `model busy (${r.status || 'error'})`, detail: `retry ${r.attempt}/${r.tries} in ${Math.round(r.wait / 1000)}s` }),
  });
  try {
    const out = await runCheck({ paragraph, client, onEvent: addTrace });
    renderResult(out);
    const s = client.stats();
    setStatus(`${s.calls} model calls, ${s.failures} retries`, '');
  } catch (err) {
    addTrace({ type: 'tool', ok: false, detail: err.message });
    setStatus('stopped: ' + err.message.slice(0, 60), 'err');
  } finally {
    runBtn.disabled = false;
  }
}

async function replay() {
  clearOutput();
  runBtn.disabled = true;
  setStatus('replaying a recorded run', 'busy');
  try {
    const res = await fetch('demo/trace.json', { cache: 'no-store' });
    if (!res.ok) throw new Error(`no recorded run (${res.status})`);
    const data = await res.json();
    for (const ev of data.events || []) {
      addTrace(ev);
      await new Promise((r) => setTimeout(r, 260));
    }
    renderResult(data.result || {});
    setStatus('recorded run', '');
  } catch (err) {
    setStatus('replay failed: ' + err.message, 'err');
  } finally {
    runBtn.disabled = false;
  }
}

runBtn.addEventListener('click', run);
replayBtn.addEventListener('click', replay);
$('clear').addEventListener('click', () => { clearOutput(); setStatus('idle', ''); });
