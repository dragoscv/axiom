#!/usr/bin/env node
// Drift check for the vendored rename toolkit. Exits 1 when the copy differs from the standard.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const STD = process.env.CODWEN_STANDARD_ROOT || "E:/gh/standard";
if (!existsSync(join(STD, "src", "rename", "classify.mjs"))) {
  process.stdout.write("rename sync: standard checkout not present - skipped\n");
  process.exit(0);
}
const PAIRS = [
  ["src/glob.mjs", "glob.mjs", "../glob.mjs", "./glob.mjs"],
  ["src/rename/classify.mjs", "classify.mjs", null, null],
  ["src/rename/manifest.mjs", "manifest.mjs", null, null],
  ["src/rename/census.mjs", "census.mjs", "../glob.mjs", "./glob.mjs"],
];
let bad = 0;
for (const [from, to, a, b] of PAIRS) {
  let txt = readFileSync(join(STD, from), "utf8");
  if (a) txt = txt.split(a).join(b);
  const vend = readFileSync(join(here, to), "utf8").split("\n").slice(2).join("\n");
  if (vend !== txt) {
    process.stdout.write(`rename sync: DRIFT in ${to} (re-vendor from ${from})\n`);
    bad++;
  }
}
if (bad) process.exit(1);
process.stdout.write("rename sync: vendored toolkit matches the standard\n");
