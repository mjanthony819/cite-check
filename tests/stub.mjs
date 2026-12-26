// Dev-only stand-in for the model, used to exercise the loop without spending
// the public endpoint's daily quota. Not shipped to the page.
export function stubClient() {
  let calls = 0;
  return {
    stats: () => ({ calls, failures: 0 }),
    async call(messages) {
      calls++;
      const user = messages.map((m) => m.content).join('\n');
      if (/Return \{"claims"/.test(user)) {
        return JSON.stringify({ claims: [
          "India is the world's most populous country.",
          'The Eiffel Tower stands in Berlin.',
          'Solar power supplied about 5% of global electricity in 2023.',
        ] });
      }
      if (/Return \{"query"/.test(user)) {
        if (/Eiffel Tower stands in Berlin/.test(user)) return JSON.stringify({ query: 'Eiffel Tower location' });
        if (/most populous country/.test(user)) return JSON.stringify({ query: 'list of countries by population' });
        return JSON.stringify({ query: 'solar power electricity generation share' });
      }
      if (/Decide one verdict/.test(user)) {
        const claim = (user.match(/Claim: "([^"]+)"/) || [])[1] || '';
        const ev = (user.match(/"""([\s\S]*?)"""/) || [])[1] || '';
        const sentences = ev.split(/(?<=[.!?])\s+/).filter((s) => s.length > 40);
        const pick = sentences.find((s) => /Eiffel/.test(s) && /Paris|Champ de Mars/.test(s)) || sentences[0] || '';
        if (/Eiffel Tower stands in Berlin/.test(claim)) {
          return JSON.stringify({ verdict: 'contradicted', quote: pick, why: 'the article places it in Paris' });
        }
        if (/most populous/.test(claim)) {
          return JSON.stringify({ verdict: 'supported', quote: pick, why: 'the article states it directly' });
        }
        return JSON.stringify({ verdict: 'insufficient', quote: '', why: 'the extract does not give that share' });
      }
      return '{}';
    },
  };
}
