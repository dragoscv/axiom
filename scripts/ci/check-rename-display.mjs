#!/usr/bin/env node
// gate:rename-display — the retired brand term must not appear as DISPLAY text anywhere new.
// The baseline is a RATCHET: it may only SHRINK.
//   exit 1  a NEW display occurrence appeared (add it to skipPaths only if it is a genuine record)
//   exit 1  a baselined row no longer occurs (STALE_BASELINE — delete it, so the same string cannot
//           be reintroduced later hiding behind the dead row)
// The toolkit is vendored under ./rename/ (do not edit); the config lives in rename/ (or .rename/).
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { census } from "./rename/census.mjs";
import { loadManifest } from "./rename/manifest.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");
const SLUG = "codai-to-codwen";
const cfgDir = existsSync(join(root, "rename", SLUG + ".json")) ? "rename" : ".rename";
const manifestFile = join(root, cfgDir, SLUG + ".json");
const baselineFile = join(root, cfgDir, SLUG + ".baseline.json");
if (!existsSync(manifestFile) || !existsSync(baselineFile)) {
  process.stderr.write("rename-display: manifest/baseline missing under " + cfgDir + "/\n");
  process.exit(1);
}
const manifest = loadManifest(manifestFile);
const c = census(root, manifest);
const baseline = new Set(JSON.parse(readFileSync(baselineFile, "utf8")).offenders || []);
const key = (o) => o.path + "::" + o.text;
const live = new Set(c.occurrences.filter((o) => o.class === "display").map(key));

const offenders = [];
const seen = new Set();
for (const o of c.occurrences) {
  if (o.class !== "display") continue;
  const k = key(o);
  if (baseline.has(k) || seen.has(k)) continue;
  seen.add(k);
  offenders.push(o);
}
if (offenders.length) {
  process.stdout.write(
    "rename-display: " +
      offenders.length +
      " NEW display occurrence(s) of the retired term:\n" +
      offenders
        .slice(0, 40)
        .map((o) => "  " + o.path + ":" + o.line + "  " + o.text)
        .join("\n") +
      (offenders.length > 40 ? "\n  ... and " + (offenders.length - 40) + " more\n" : "\n") +
      "Use the new brand, or (only for a genuine record) add the path to skipPaths in " +
      cfgDir +
      "/" +
      SLUG +
      ".json.\n",
  );
  process.exit(1);
}

const resolved = [...baseline].filter((k) => !live.has(k));
if (resolved.length) {
  process.stdout.write(
    "rename-display: STALE_BASELINE - " +
      resolved.length +
      " baselined row(s) no longer occur; delete them:\n" +
      resolved
        .slice(0, 20)
        .map((k) => "  " + k + "\n")
        .join("") +
      "Refresh the baseline with --write-baseline (see the README beside the manifest).\n",
  );
  process.exit(1);
}
process.stdout.write("rename-display: ok (" + live.size + " baselined)\n");
