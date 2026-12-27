import { runCheck } from './agent.js';
import { makeClient, DEFAULT_ENDPOINT } from './model.js';

const $ = (id) => document.getElementById(id);
const paragraphEl = $('paragraph');
const traceEl = $('trace');
const cardsEl = $('cards');
const summaryEl = $('summary');
const statusEl = $('status');
const runBtn = $('run');
const selectEl = $('runSelect');

const settings = loadSettings();
$('endpoint').value = settings.endpoint || '';
$('model').value = settings.model || '';
$('apikey').value = settings.apiKey || '';

let recorded = null;

function loadSettings() {
  try { return JSON.parse(localStorage.getItem('citecheck.settings') || '{}'); } catch (_) { return {}; }
}
$('saveSettings').addEventListener('click', () => {
  const s = { endpoint: $('endpoint').value.trim(), model: $('model').value.trim(), apiKey: $('apikey').value };
  localStorage.setItem('citecheck.settings', JSON.stringify(s));
  Object.assign(settings, s);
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

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function addTrace(ev) {
  const li = document.createElement('li');
  const kind = ev.type === 'tool' ? (ev.ok === false ? 'err' : 'tool') : ev.type === 'gate' ? 'gate' : ev.type === 'step' ? 'step' : 'obs';
  const kindLabel = ev.type === 'tool' ? (ev.ok === false ? 'tool failed' : 'tool') : ev.type;
  li.innerHTML = `<span class="kind ${kind}">${escapeHtml(kindLabel)}</span>
    <span class="detail">${ev.label ? `<span class="label">${escapeHtml(ev.label)}</span> ` : ''}${escapeHtml(ev.detail || '')}</span>`;
  traceEl.appendChild(li);
}

function renderResult(out) {
  const { counts = {}, results = [], ms = 0 } = out;
  summaryEl.textContent = `${results.length} claim(s): ${counts.supported || 0} supported, ${counts.contradicted || 0} contradicted, ${counts.insufficient || 0} not settled.${ms ? ` ${(ms / 1000).toFixed(1)}s.` : ''}`;
  cardsEl.innerHTML = '';
  for (const r of results) {
    const card = document.createElement('article');
    card.className = 'card';
    const src = r.source
      ? `<a href="${escapeHtml(r.source.url)}" target="_blank" rel="noopener">${escapeHtml(r.source.title)}</a>`
      : 'no source';
    card.innerHTML = `
      <span class="badge ${escapeHtml(r.verdict)}">${escapeHtml(String(r.verdict).replace('_', ' '))}</span>
      <h3>${escapeHtml(r.claim)}</h3>
      ${r.quote ? `<p class="quote">&ldquo;${escapeHtml(r.quote)}&rdquo;</p>` : ''}
      <p class="why">${escapeHtml(r.why || '')}${r.attempts ? ` &middot; ${r.attempts} search attempt(s)` : ''} &middot; ${src}</p>`;
    cardsEl.appendChild(card);
  }
}

async function loadRecorded() {
  try {
    // cache-buster: the recorded runs change when a new set is recorded, and a
    // stale CDN copy would show an old run under the new label.
    const res = await fetch(`runs.json?ts=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`no recorded runs (${res.status})`);
    recorded = await res.json();
    selectEl.innerHTML = '';
    (recorded.runs || []).forEach((run, i) => {
      const opt = document.createElement('option');
      opt.value = String(i);
      opt.textContent = run.label || `Run ${i + 1}`;
      selectEl.appendChild(opt);
    });
    selectEl.addEventListener('change', () => showRun(Number(selectEl.value)));
    showRun(0);
  } catch (err) {
    setStatus('no recorded runs: ' + err.message, 'err');
  }
}

function showRun(i) {
  const run = recorded?.runs?.[i];
  if (!run) return;
  clearOutput();
  paragraphEl.value = run.paragraph || '';
  for (const ev of run.events || []) addTrace(ev);
  renderResult(run.result || {});
  const when = run.recorded_at ? new Date(run.recorded_at).toLocaleString() : '';
  setStatus(`recorded run${when ? ' · ' + when : ''}${run.model ? ' · ' + run.model : ''}`, '');
}

async function runLive() {
  const paragraph = paragraphEl.value.trim();
  if (!paragraph) { setStatus('nothing to check', 'err'); return; }
  if (!settings.apiKey && !settings.endpoint) {
    $('liveNote').textContent = 'Running on the keyless default endpoint. It allows a limited number of replies per network per day; if it refuses, add an endpoint and key under Model settings.';
  }
  clearOutput();
  runBtn.disabled = true;
  setStatus('working', 'busy');
  const client = makeClient({
    endpoint: settings.endpoint || DEFAULT_ENDPOINT,
    apiKey: settings.apiKey,
    model: settings.model || 'openai',
    onRetry: (r) => addTrace({ type: 'gate', label: `model busy (${r.status || 'error'})`, detail: `retry ${r.attempt}/${r.tries} in ${Math.round(r.wait / 1000)}s` }),
  });
  try {
    const out = await runCheck({ paragraph, client, onEvent: addTrace });
    renderResult(out);
    const s = client.stats();
    setStatus(`live · ${s.calls} model calls, ${s.failures} retries`, '');
  } catch (err) {
    addTrace({ type: 'tool', ok: false, detail: err.message });
    setStatus('stopped: ' + err.message.slice(0, 60), 'err');
  } finally {
    runBtn.disabled = false;
  }
}

runBtn.addEventListener('click', runLive);
$('clear').addEventListener('click', () => { clearOutput(); setStatus('idle', ''); });

loadRecorded();
