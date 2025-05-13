import { homedir } from "node:os";

console.log = console.error; // stdout is reserved for the JSON result

const mod = await import(`${homedir()}/.pi/agent/extensions/web-search/node_modules/pi-web-access/gemini-search.ts`);
const search = mod.search ?? mod.default?.search; // jiti puts named exports under default

const r = await search(process.argv[2], { provider: "exa", numResults: 5 });
process.stdout.write(JSON.stringify({
  answer: r.answer ?? "",
  results: (r.results ?? []).map(({ title, url, snippet }) => ({ title, url, snippet })),
}));
