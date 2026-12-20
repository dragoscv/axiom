#!/usr/bin/env node
/**
 * gen-findings-status — turn the committed finding manifest
 * `docs/research/findings-2.json` into
 * `docs/research/2026-11-11-reality-check-2-status.md`, PROVING every `fixed`
 * row against git instead of remembering it.
 *
 * Why this exists: the audit's findings and the report that describes them were
 * kept in git-ignored scratch and part of it was lost. A committed manifest plus
 * a generator that checks each row against git makes the status reproducible.
 *
 * Checks, in order (EVERY failure is collected and reported, none stops the
 * others — the script exits 1 only after it has tried them all):
 *   1. the manifest parses and every row has id / area / status
 *      (status ∈ {fixed, open, accepted, deviation});
 *   2. every `fixed` row's commit exists and is an ancestor of HEAD
 *      (`git merge-base --is-ancestor <sha> HEAD`);
 *   3. every `fixed` row's test path exists on disk;
 *   4. a row's `testName`, when present, appears literally in that test file.
 *
 * On success it writes the Markdown status table and prints one
 * `OK gen-findings-status: <n> rows, <k> verified` line.
 *
 * Usage: node scripts/gen-findings-status.mjs
 */
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { exists, REPO_ROOT, readJson, readText } from "./_guard-lib.mjs";

const NAME = "gen-findings-status";
const MANIFEST = join(REPO_ROOT, "docs", "research", "findings-2.json");
const OUTPUT = join(REPO_ROOT, "docs", "research", "2026-11-11-reality-check-2-status.md");

/** The closed set of statuses a row may carry. */
const STATUSES = ["fixed", "open", "accepted", "deviation"];
const STATUS_SET = new Set(STATUSES);

/** Run git read-only, returning { status, stdout, stderr }; never throws. */
function git(...a) {
  const r = spawnSync("git", a, { cwd: REPO_ROOT, encoding: "utf8", timeout: 20_000 });
  return {
    status: r.status ?? 1,
    stdout: (r.stdout ?? "").trim(),
    stderr: (r.stderr ?? "").trim(),
  };
}

/** Print every problem as a FAIL line and set a failing exit code (flushes on return). */
function fail(lines) {
  for (const l of lines) console.log(`FAIL ${NAME}: ${l}`);
  process.exitCode = 1;
}

/** Natural order for ids: same letter prefix compares numerically (MC-2 < MC-10). */
function cmpId(a, b) {
  const pa = /^([A-Za-z]+)-(\d+)$/.exec(a ?? "");
  const pb = /^([A-Za-z]+)-(\d+)$/.exec(b ?? "");
  if (pa && pb) {
    if (pa[1] !== pb[1]) return pa[1] < pb[1] ? -1 : 1;
    return Number(pa[2]) - Number(pb[2]);
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Escape a table cell: no raw pipes, no newlines. */
function cell(v) {
  return String(v ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ");
}

function main() {
  // --- 1. read + validate the manifest -----------------------------------------
  if (!exists(MANIFEST)) return fail(["manifest not found: docs/research/findings-2.json"]);

  let manifest;
  try {
    manifest = readJson(MANIFEST);
  } catch (e) {
    return fail([`manifest is not valid JSON: ${e.message}`]);
  }
  const rows = Array.isArray(manifest?.findings) ? manifest.findings : null;
  if (!rows) return fail(['manifest has no "findings" array']);

  const problems = [];
  rows.forEach((row, i) => {
    const at = `row ${i + 1}${row?.id ? ` (${row.id})` : ""}`;
    for (const k of ["id", "area", "status"]) {
      if (typeof row?.[k] !== "string" || row[k].length === 0)
        problems.push(`${at}: missing "${k}"`);
    }
    if (typeof row?.status === "string" && !STATUS_SET.has(row.status))
      problems.push(`${at}: status "${row.status}" not in {${STATUSES.join(", ")}}`);
  });

  // --- 2-4. prove every fixed row ----------------------------------------------
  let verified = 0;
  for (const row of rows) {
    if (row.status !== "fixed") continue;
    const id = typeof row.id === "string" && row.id ? row.id : `row (area=${row.area ?? "?"})`;
    let rowOk = true;

    // 2. commit exists and is an ancestor of HEAD
    if (typeof row.commit === "string" && row.commit.length > 0) {
      const rev = git("rev-parse", "--verify", "--quiet", `${row.commit}^{commit}`);
      if (rev.status !== 0) {
        problems.push(`${id}: commit ${row.commit} does not exist`);
        rowOk = false;
      } else if (git("merge-base", "--is-ancestor", row.commit, "HEAD").status !== 0) {
        problems.push(`${id}: commit ${row.commit} is not an ancestor of HEAD`);
        rowOk = false;
      }
    } else {
      problems.push(`${id}: fixed row has no "commit"`);
      rowOk = false;
    }

    // 3. the test path exists on disk (+ 4. the literal testName, when given)
    if (typeof row.test === "string" && row.test.length > 0) {
      const abs = join(REPO_ROOT, row.test);
      if (!exists(abs)) {
        problems.push(`${id}: test path not found: ${row.test}`);
        rowOk = false;
      } else if (typeof row.testName === "string" && row.testName.length > 0) {
        if (!readText(abs).includes(row.testName)) {
          problems.push(
            `${id}: ${row.test} does not contain the literal test name "${row.testName}"`,
          );
          rowOk = false;
        }
      }
    } else {
      problems.push(`${id}: fixed row has no "test"`);
      rowOk = false;
    }

    if (rowOk) verified++;
  }

  if (problems.length > 0) return fail(problems);

  // --- 5. render the Markdown status table -------------------------------------
  const sorted = [...rows].sort((x, y) =>
    x.area === y.area ? cmpId(x.id, y.id) : x.area < y.area ? -1 : 1,
  );
  const counts = Object.fromEntries(
    STATUSES.map((s) => [s, rows.filter((r) => r.status === s).length]),
  );

  const md = [
    "# Reality check #2 — findings status (2026-11-11)",
    "",
    "Committed status of every finding from reality check #2. Each `fixed` row is",
    "PROVEN against git: the commit must exist and be an ancestor of `HEAD`, and the",
    "test path must exist on disk. Rows that are `accepted` or a `deviation` carry no",
    "commit or test by design.",
    "",
    "| id | status | commit | test | what |",
    "|----|--------|--------|------|------|",
  ];
  for (const r of sorted) {
    const isFixed = r.status === "fixed";
    md.push(
      `| ${cell(r.id)} | ${cell(r.status)} | ${isFixed ? `\`${cell(r.commit)}\`` : "—"} | ` +
        `${isFixed ? `\`${cell(r.test)}\`` : "—"} | ${cell(r.what)} |`,
    );
  }
  md.push("", "## Counts", "");
  for (const s of STATUSES) md.push(`- ${s}: ${counts[s]}`);
  md.push(
    "",
    "---",
    "",
    "This table is generated by `scripts/gen-findings-status.mjs` from",
    "`docs/research/findings-2.json` and must not be edited by hand. Edit the manifest",
    "and re-run `node scripts/gen-findings-status.mjs` to regenerate it.",
    "",
  );
  writeFileSync(OUTPUT, md.join("\n"), "utf8");

  console.log(`OK gen-findings-status: ${rows.length} rows, ${verified} verified`);
}

try {
  main();
} catch (e) {
  console.log(`FAIL ${NAME}: ${e?.stack ?? e}`);
  process.exitCode = 1;
}
