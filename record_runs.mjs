// Records the runs the page opens on. Real model, real Wikipedia, saved with
// the full trace so the page can show them with no key.
//
//   node scripts/record_runs.mjs            # real runs, writes runs.json
//   node scripts/record_runs.mjs --stub     # stub model, for testing the plumbing
import fs from 'node:fs';
import { runCheck } from '../agent.js';
import { makeClient } from '../model.js';

const useStub = process.argv.includes('--stub');
const client = useStub
  ? (await import('../tests/stub.mjs')).stubClient()
  : makeClient({ onRetry: (r) => console.error(`  retry ${r.attempt}/${r.tries} (${r.status || r.message}) in ${Math.round(r.wait / 1000)}s`) });

const PARAGRAPHS = [
  {
    label: 'Mixed paragraph: one true claim, one false, one unsettled',
    paragraph: "India is the world's most populous country. The Eiffel Tower stands in Berlin. Solar power supplied about 5% of global electricity in 2023.",
  },
  {
    label: 'Science paragraph: two checkable claims',
    paragraph: 'Mount Everest is the tallest mountain above sea level on Earth. Light travels at about 300,000 kilometres per second in a vacuum.',
  },
  {
    label: 'History paragraph with a misattributed claim',
    paragraph: 'The 1918 flu pandemic killed more people than the First World War. Aspirin was first synthesised by Bayer in 1825.',
  },
];

const runs = [];
for (const item of PARAGRAPHS) {
  const events = [];
  console.error(`\n== ${item.label}`);
  const result = await runCheck({ paragraph: item.paragraph, client, maxClaims: 3, onEvent: (e) => { events.push(e); console.error('   ', e.type, e.label || '', (e.detail || '').slice(0, 90)); } });
  runs.push({ label: item.label, model: useStub ? 'stub' : 'gpt-6-luna-classic (keyless default endpoint)', recorded_at: new Date().toISOString(), paragraph: item.paragraph, events, result });
}

const out = {
  note: useStub
    ? 'Stub model. Plumbing test only, not real model output.'
    : 'Real runs: the model wrote the queries and the verdicts, the tools fetched live English Wikipedia, and every quoted sentence was checked against the article before the verdict was kept.',
  recorded_with: useStub ? 'stub' : 'keyless default endpoint (text.pollinations.ai), model gpt-6-luna-classic',
  generated_at: new Date().toISOString(),
  runs,
};
fs.writeFileSync(new URL('../runs.json', import.meta.url), JSON.stringify(out, null, 1));
console.log(`\nwrote runs.json with ${runs.length} runs`);
for (const r of runs) console.log(` ${r.label}: ${JSON.stringify(r.result.counts)}`);
