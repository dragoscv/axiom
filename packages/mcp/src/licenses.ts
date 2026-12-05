/**
 * `axiom licenses` (S-1427, legal writer): print AXIOM's own licence and the third-party notices
 * shipped with the package. The notices are generated from the package's BUNDLE graph by
 * `scripts/gen-third-party-notices.mjs` and embedded in the tarball
 * (`THIRD_PARTY_NOTICES.md`, in the `files` list of `packages/mcp`), so this verb reads exactly what
 * the shipped artifact bundles - no network, no registry, no guess. Read-only.
 *
 * The CLI table (`cli-commands.ts`) is the integrator's; this module only exports the handler and
 * its usage. Wiring request is recorded in the S-1427 handoff.
 */
import { readFile } from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ascii, type CliIo } from "./fleet.js";
import { PACKAGE_VERSION } from "./version.js";

/** AXIOM's own licence and the one-line non-affiliation statement shown with every listing. */
export const PROJECT_LICENSE = "MIT";
export const NON_AFFILIATION =
  "AXIOM is an independent open-source project; it is not affiliated with, endorsed by, or " +
  "sponsored by any AI model provider or by the Model Context Protocol project. Product names " +
  "are the trademarks of their respective owners.";

export interface ThirdPartyRow {
  name: string;
  version: string;
  license: string;
}

export interface LicensesResult {
  version: string;
  license: string;
  noticesPath: string;
  packages: ThirdPartyRow[];
  nonAffiliation: string;
}

/** Data rows of the notices table (`| Package | Version | License | Repository |`). */
export function parseNotices(text: string): ThirdPartyRow[] {
  const rows: ThirdPartyRow[] = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|\s*$/);
    if (m === null) continue;
    const name = (m[1] ?? "").trim();
    if (name === "Package" || name === "" || /^-+$/.test(name)) continue;
    rows.push({ name, version: (m[2] ?? "").trim(), license: (m[3] ?? "").trim() });
  }
  return rows;
}

export function renderLicenses(r: LicensesResult): string[] {
  const lines = [
    `axiom ${r.version} - AXIOM is licensed under the ${r.license} License (see LICENSE).`,
    `third-party notices: ${r.packages.length} bundled package(s) - ${r.noticesPath}`,
  ];
  if (r.packages.length === 0) lines.push("no third-party package is listed in the notices file");
  for (const p of r.packages) lines.push(`  ${p.license.padEnd(16)} ${p.name}@${p.version}`);
  lines.push("", r.nonAffiliation);
  return lines.map(ascii);
}

/** The shipped notices file, next to this module (works from `src/` and from `dist/`). */
export function defaultNoticesPath(): string {
  return fileURLToPath(new URL("../THIRD_PARTY_NOTICES.md", import.meta.url));
}

export const LICENSES_USAGE =
  "usage: axiom licenses [--root <dir>] [--notices <file>] [--json]\n" +
  "  prints AXIOM's licence and the third-party notices bundled with the package";

/** `axiom licenses`. Exit 0 = printed, 2 = usage error or the notices file is missing. */
export async function licensesMain(argv: string[], io: CliIo): Promise<number> {
  let values: { root?: string; notices?: string; json?: boolean };
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        root: { type: "string" },
        notices: { type: "string" },
        json: { type: "boolean" },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (err) {
    io.stderr(`ERR_USAGE ${err instanceof Error ? err.message : String(err)}\n${LICENSES_USAGE}`);
    return 2;
  }

  const noticesPath = await resolveNoticesPath(values);
  let text: string;
  try {
    text = await readFile(noticesPath, "utf8");
  } catch {
    io.stderr(`ERR_NOT_FOUND notices file not found: ${ascii(noticesPath)}\n${LICENSES_USAGE}`);
    return 2;
  }

  const result: LicensesResult = {
    version: PACKAGE_VERSION,
    license: PROJECT_LICENSE,
    noticesPath,
    packages: parseNotices(text),
    nonAffiliation: NON_AFFILIATION,
  };
  if (values.json === true) io.stdout(JSON.stringify(result, null, 2));
  else for (const l of renderLicenses(result)) io.stdout(l);
  return 0;
}

/** `--notices` wins, then `--root` (repo root or a package dir), then the shipped file. */
async function resolveNoticesPath(values: { root?: string; notices?: string }): Promise<string> {
  if (values.notices !== undefined) return path.resolve(values.notices);
  if (values.root !== undefined) {
    const root = path.resolve(values.root);
    for (const candidate of [
      path.join(root, "THIRD_PARTY_NOTICES.md"),
      path.join(root, "packages", "mcp", "THIRD_PARTY_NOTICES.md"),
    ]) {
      try {
        await readFile(candidate, "utf8");
        return candidate;
      } catch {
        /* try the next candidate */
      }
    }
    return path.join(root, "THIRD_PARTY_NOTICES.md");
  }
  return defaultNoticesPath();
}
