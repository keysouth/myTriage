// Prints every accuracy run: prompt, model, score, and the messages each run got wrong.
// Usage: npm run eval:history
import { readdir, readFile } from "node:fs/promises";

const dir = new URL("../eval/runs/", import.meta.url);
const files = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort();
console.log("When (UTC)        Set            Prompt    Type acc.  Missed urgent   False alarms    Wrong type");
for (const f of files) {
  const r = JSON.parse(await readFile(new URL(f, dir), "utf8"));
  const s = r.score;
  const ids = (xs: (string | { id: string })[]) => (xs.length ? xs.map((x) => (typeof x === "string" ? x : x.id)).join(",") : "-");
  console.log(
    `${f.slice(0, 16).replace("T", " ").replace(/-(\d\d)$/, ":$1")}  ${s.set.padEnd(13)}  ${r.promptVersion.padEnd(8)}  ${`${Math.round(s.typeAccuracy * 100)}%`.padStart(9)}  ` +
    `${ids(s.missedUrgent).padEnd(14)}  ${ids(s.falseAlarms).padEnd(14)}  ${ids(s.wrongType)}${s.passed ? "" : "   FAILED"}`);
}
