# Cite Check

An AI agent that checks the factual claims in a paragraph, and refuses to guess.

Paste a paragraph. The agent splits it into atomic claims, searches Wikipedia through its own tools, reads the
articles, judges each claim against the evidence, and then checks its own verdict: a claim is only reported as
**supported** or **contradicted** when the sentence it quotes is actually present in the article it fetched. If the
quote is not there, the verdict is downgraded to **insufficient** and the trace says so.

That last step is the point. An LLM asked to fact-check will happily produce a confident verdict with an invented
citation. Cite Check treats the model as the planner and the judge, and treats its output as untrusted until the code
has verified it against the evidence.

## Why this is an agent and not a prompt

The model never sees the answer. It runs in a loop, one decision at a time:

1. **Plan** - split the paragraph into at most five atomic, checkable claims. Opinions and predictions are dropped.
2. **Search** - the model writes a short Wikipedia query for one claim. It is told which queries it already tried.
3. **Read** - the agent fetches the top hits, scores each article for relevance (keyword overlap with the claim plus
   how much of the article title the claim names), and keeps the best one.
4. **Select** - the article is cut down to the passages that actually share vocabulary with the claim. A model handed
   30,000 characters drifts; a model handed the four most relevant paragraphs does not.
5. **Judge** - the model returns one of `supported`, `contradicted`, `insufficient`, plus a verbatim quote.
6. **Verify** - the code normalises the quote and the article text and checks containment. A quote that is not in the
   source cannot produce a supported or contradicted verdict.
7. **Repair** - if the verdict is `insufficient`, the agent goes round again with a different query, up to three
   attempts. If the model repeats a query it already used, the agent widens it with an unused word from the claim, so
   the retry is a different search rather than the same one twice.

## What it does when things go wrong

These are the cases the loop is built around, and every one of them is visible in the trace pane:

| Failure | What the agent does |
| --- | --- |
| Search returns nothing | Records an empty result, asks the model for a different query, retries |
| Article has no extract / 404 | Logs the failed tool call and tries the next hit |
| Results are irrelevant | Relevance gate rejects pages below threshold, keeps looking |
| Model returns prose instead of JSON | Lenient parser (fences, surrounding prose, first balanced object); if it still fails, the step is marked unparseable and treated as `insufficient` |
| Model quotes a sentence that is not in the source | Verdict downgraded, reason recorded: "the model quoted something that is not in the source" |
| Model endpoint is rate limited (HTTP 402/429) | Retries with a widening backoff, falls back to the endpoint's plain-text route, and prints every retry in the trace |
| Model repeats a query | The agent widens the query itself |

## Running it

The page is static. Serve the folder and open it:

```bash
python3 -m http.server 8000
# then open http://localhost:8000
```

To re-record the runs the page opens on:

```bash
node record_runs.mjs          # real model, writes runs.json
node record_runs.mjs --stub   # plumbing test, no model calls
```

No build step, no dependencies, no bundler.

**Model.** The default endpoint is keyless so the page works out of the box. It is a public service with a daily free
limit per network, so under load you will see it answer `402 Free limit reached`; the agent shows that as a retry in
the trace. Paste any OpenAI-compatible endpoint and key under **Model settings** to run on your own model - the key is
kept in `localStorage` in your browser and is sent only to the endpoint you name.

**Recorded runs.** The page opens on a recorded run: real end-to-end runs of this agent, saved with the full trace,
the paragraphs checked and the verdicts it produced, each stamped with the time it was recorded and the model it ran
on. They need no key and no model access, and they are real output, not mockups. Pick a different run from the
selector at the top.

**Live mode.** With an endpoint and key under Model settings, the same loop runs in the browser on your own model.

## What it scored

A six-claim test set, run through the live page on 27 December 2026: three claims labelled *supported* and three
labelled *contradicted* by hand, then compared with what the agent returned.

**5 of 6 verdicts matched the hand label.** All six carried a quote that was actually present in the article the agent
fetched, so none of the six rested on an invented citation. The one miss was a claim that is true and well covered
("the adult human body has 206 bones"): the agent returned `insufficient` after three attempts. Every error so far is a
refusal, not a false confirmation.

Six claims is a small set and this is not an accuracy claim. It is the number the code produced, and the harness that
produced it (`eval/run.mjs`, `eval/claims.json`) is in the repo so it can be re-run and extended.

## What it is not

- It checks against English Wikipedia only. A claim that Wikipedia does not cover comes back `insufficient`, which is
  the honest answer rather than a guess.
- It checks what a claim asserts, not whether the source is a good source. Wikipedia is a starting point, not a
  citation standard.
- It does not rewrite the paragraph. It tells you which claims survive contact with a source and which do not.

## Layout

```
index.html        the page
styles.css
app.js            UI: recorded runs, live mode, trace pane, verdict cards
agent.js          the loop: plan, search, read, select, judge, verify, repair
model.js          model client: OpenAI-compatible, retries, backoff, lenient JSON
tools.js          Wikipedia search and page fetch, relevance and passage selection
runs.json         the recorded runs the page opens on
record_runs.mjs   records those runs: real model, real Wikipedia, full trace
make_video.py     builds the captioned demo from real screenshots
tests/stub.mjs    a stand-in model used to exercise the loop without spending quota
```

## AI disclosure

The code was written with AI coding agents under my direction, and I can explain every part of it. The product itself
is an agent: the model plans and judges, and the code verifies.
