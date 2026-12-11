#!/usr/bin/env node
/**
 * check-required-checks — the "main: required checks" ruleset must name the
 * check runs the workflows actually report.
 *
 * GitHub matches a required status check against the CHECK RUN NAME — the job's
 * `name:` value, expanded for every matrix combination — and never against the
 * job id in the workflow YAML. A ruleset that lists job ids therefore requires
 * contexts that no job ever reports; a required context that never appears is
 * "Expected — waiting for status to be reported" forever, so EVERY pull request
 * to main is unmergeable and no job is red to explain why. Measured 2026-12-11:
 * six of the seven required contexts mismatched (`docs-guards` vs `docs guards`,
 * `quality` vs the four matrix legs, `rust` vs `rust / axiom-hook`,
 * `golden-cross-os` vs `golden digests / …`, `conformance` vs
 * `mcp conformance / ubuntu`, `verify-action` vs `verify-tree action / ubuntu`)
 * and pull request #56 sat BLOCKED with all fifteen checks green.
 *
 * The contract lives in `.github/required-checks.json` (one entry per job, each
 * naming the contexts that job produces) and is checked from both sides:
 *
 *   1. STATIC: every listed context is a name its job actually reports. Renaming
 *      a job without updating the manifest fails here, and so does a manifest
 *      entry for a job that does not exist.
 *   2. LIVE: the ruleset on GitHub lists exactly those contexts. This half needs
 *      credentials that can read the ruleset (`gh` on PATH, or GH_TOKEN /
 *      GITHUB_TOKEN); without them the guard reports OK with a note, because a
 *      fresh checkout has no network identity. It never fails on an unreachable
 *      API — only on a ruleset that disagrees with the manifest.
 *
 * Node builtins only: guards run before `pnpm install`.
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { args, exists, REPO_ROOT, readJson, readText, report } from "./_guard-lib.mjs";

const NAME = "required-checks";
const MANIFEST = join(REPO_ROOT, ".github", "required-checks.json");
const WORKFLOW_DIR = join(REPO_ROOT, ".github", "workflows");
const WORKFLOWS = ["ci.yml"];

if (!exists(MANIFEST)) {
  report(NAME, [`.github/required-checks.json is missing`]);
}
const manifest = readJson(MANIFEST);

/** `${{ matrix.key }}` in a display name. */
const MATRIX_REF_SRC = "\\$\\{\\{\\s*matrix\\.([A-Za-z0-9_]+)\\s*\\}\\}";
/** The same expression without a capture group: `String.split` keeps captured groups as parts. */
const MATRIX_REF_SPLIT = /\$\{\{\s*matrix\.[A-Za-z0-9_]+\s*\}\}/g;
const hasMatrixRef = (s) => new RegExp(MATRIX_REF_SRC).test(s);
const replaceMatrixRefs = (s, fn) => s.replace(new RegExp(MATRIX_REF_SRC, "g"), fn);

function unquote(s) {
  const t = s.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

/**
 * Job id → the display names it can report, parsed out of the workflow text.
 * `names === null` means the name has matrix placeholders we could not resolve
 * to concrete combinations (the caller then matches it as a pattern).
 */
function jobsOf(text) {
  const lines = text.split(/\r?\n/);
  const jobs = new Map();
  let inJobs = false;
  let job = null;
  let inMatrix = false;

  for (const line of lines) {
    if (/^jobs:\s*$/.test(line)) {
      inJobs = true;
      continue;
    }
    if (!inJobs) continue;
    if (/^\S/.test(line)) break; // left the jobs block

    const start = /^ {2}([A-Za-z0-9_.-]+):\s*$/.exec(line);
    if (start) {
      job = { id: start[1], name: null, combos: [], lists: new Map() };
      jobs.set(job.id, job);
      inMatrix = false;
      continue;
    }
    if (!job) continue;

    if (/^\s+matrix:\s*$/.test(line)) {
      inMatrix = true;
      continue;
    }
    if (/^ {4}\S/.test(line)) inMatrix = false; // a new job-level key ends the matrix block
    const nameLine = /^ {4}name:\s*(\S.*)$/.exec(line);
    if (nameLine && job.name === null) {
      job.name = unquote(nameLine[1]);
      continue;
    }
    const combo = /^\s*- \{([^}]*)\}\s*$/.exec(line);
    if (inMatrix && combo) {
      const values = {};
      for (const part of combo[1].split(",")) {
        const kv = /^\s*([A-Za-z0-9_]+)\s*:\s*(.+?)\s*$/.exec(part);
        if (kv) values[kv[1]] = unquote(kv[2]);
      }
      if (Object.keys(values).length > 0) job.combos.push(values);
      continue;
    }
    // `os: [ubuntu-24.04, windows-2025]` — the shorthand matrix form, which has no `include:`.
    const listed = inMatrix ? /^\s*([A-Za-z0-9_]+)\s*:\s*\[([^\]]*)\]\s*$/.exec(line) : null;
    if (listed) {
      const values = listed[2]
        .split(",")
        .map((v) => unquote(v))
        .filter(Boolean);
      if (values.length > 0) job.lists.set(listed[1], values);
    }
  }

  for (const j of jobs.values()) {
    if (j.combos.length === 0 && j.lists.size > 0) {
      // Cross product of the shorthand lists: one combination per leg.
      let combos = [{}];
      for (const [key, values] of j.lists) {
        combos = combos.flatMap((c) => values.map((v) => ({ ...c, [key]: v })));
      }
      j.combos = combos;
    }
    const template = j.name ?? j.id;
    if (!hasMatrixRef(template)) {
      j.names = new Set([template]);
      continue;
    }
    const expanded = new Set();
    for (const values of j.combos) {
      let missing = false;
      const one = replaceMatrixRefs(template, (_, key) => {
        if (values[key] === undefined) missing = true;
        return values[key] ?? "";
      });
      if (!missing) expanded.add(one);
    }
    j.names = expanded.size > 0 ? expanded : null;
  }
  return jobs;
}

/** Pattern for a display name with unresolved matrix placeholders. */
function patternOf(template) {
  const parts = template
    .split(MATRIX_REF_SPLIT)
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${parts.join(".+?")}$`);
}

const jobs = new Map();
for (const file of WORKFLOWS) {
  const path = join(WORKFLOW_DIR, file);
  if (!exists(path)) {
    report(NAME, [`.github/workflows/${file} is missing`]);
  }
  for (const [id, j] of jobsOf(readText(path))) jobs.set(id, { ...j, file });
}

const problems = [];
const notes = [];
const live = new Set();

for (const entry of manifest.checks ?? []) {
  const job = jobs.get(entry.job);
  if (!job) {
    problems.push(`the ruleset requires a job "${entry.job}" that no workflow defines`);
    continue;
  }
  const pattern = job.names === null ? patternOf(job.name ?? job.id) : null;
  for (const context of entry.contexts ?? []) {
    if (job.names !== null && !job.names.has(context)) {
      problems.push(
        `job "${entry.job}" (${job.file}) reports ${[...job.names].map((n) => `"${n}"`).join(", ")} but the ruleset requires "${context}"`,
      );
    } else if (pattern !== null && !pattern.test(context)) {
      problems.push(
        `job "${entry.job}" (${job.file}) has the display name "${job.name}", which cannot report "${context}"`,
      );
    }
    live.add(context);
  }
}

// ---------------------------------------------------------------------------
// LIVE half: compare the manifest with the ruleset GitHub actually enforces.
// ---------------------------------------------------------------------------
function slug() {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  const r = spawnSync("git", ["remote", "get-url", "origin"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 20_000,
  });
  const url = (r.stdout ?? "").trim();
  const m = /github\.com[/:]([^/]+)\/(.+?)(?:\.git)?$/.exec(url);
  return m ? `${m[1]}/${m[2]}` : null;
}

function liveContexts() {
  const repo = slug();
  if (!repo) return { skipped: "no origin remote or GITHUB_REPOSITORY" };
  const probe = spawnSync("gh", ["--version"], { encoding: "utf8", timeout: 20_000 });
  if (probe.status !== 0) return { skipped: "gh is not on PATH" };
  const token =
    process.env.AXIOM_ADMIN_TOKEN || process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "";
  const env = token ? { ...process.env, GH_TOKEN: token } : process.env;
  const list = spawnSync("gh", ["api", `repos/${repo}/rulesets`, "--jq", ".[].id"], {
    encoding: "utf8",
    timeout: 30_000,
    env,
  });
  if (list.status !== 0)
    return { skipped: `gh api rulesets failed: ${(list.stderr ?? "").trim()}` };
  const ids = (list.stdout ?? "").trim().split("\n").filter(Boolean);
  for (const id of ids) {
    const one = spawnSync("gh", ["api", `repos/${repo}/rulesets/${id}`], {
      encoding: "utf8",
      timeout: 30_000,
      env,
    });
    if (one.status !== 0) continue;
    let parsed;
    try {
      parsed = JSON.parse(one.stdout);
    } catch {
      continue;
    }
    if (parsed.name !== manifest.ruleset) continue;
    const rule = (parsed.rules ?? []).find((r) => r.type === "required_status_checks");
    return { contexts: (rule?.parameters?.required_status_checks ?? []).map((c) => c.context) };
  }
  return { skipped: `no ruleset named "${manifest.ruleset}"` };
}

const result = args.has("--no-live") ? { skipped: "--no-live" } : liveContexts();
if (result.skipped) {
  notes.push(`live ruleset not checked (${result.skipped})`);
} else {
  const onGithub = new Set(result.contexts);
  for (const context of live) {
    if (!onGithub.has(context))
      problems.push(`"${manifest.ruleset}" does not require "${context}"`);
  }
  for (const context of onGithub) {
    if (!live.has(context))
      problems.push(`"${manifest.ruleset}" requires an unlisted "${context}"`);
  }
  notes.push(`live ruleset agrees (${onGithub.size} contexts)`);
}

report(NAME, problems, { notes, stats: { jobs: jobs.size, contexts: live.size } });
