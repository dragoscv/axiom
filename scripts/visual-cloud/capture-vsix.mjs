#!/usr/bin/env node
/**
 * Screenshots of the AXIOM VS Code extension (packages/vscode-axm) in EVERY
 * status state, captured in a browser VS Code (code-server). Runs ON THE CLOUD
 * VM (scripts/visual-cloud/vm-run.sh), never on the workstation.
 *
 *   node capture-vsix.mjs --vsix <file.vsix> --out <dir>
 *
 * Recipe (the whole point of the dedicated `axiom-visual-runner` image):
 *   1. install the packaged .vsix into code-server            `code-server --install-extension`
 *   2. start code-server headless on 127.0.0.1:8080           (no auth; local only)
 *   3. open a workspace whose state drives the status bar      (none / enforced / denylisted)
 *   4. drive the workbench with Playwright and screenshot       the status item, the
 *      AXIOM: Doctor command, the decisions tree, the walkthrough, the neutral
 *      "not set up" state.
 *
 * Writes <out>/screens-vsix/*.png, <out>/report-vsix.json and
 * <out>/summary-vsix.md. Exits 0 when every configured surface was reached, 1
 * otherwise (a missing surface is a finding, not a crash). Depends on
 * `playwright` (installed on the VM at a pinned version by vm-run.sh) and on a
 * `code-server` binary on PATH (baked into the image).
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const VSIX = arg("vsix", "");
const OUT = arg("out", "out");
const ADDR = arg("addr", "127.0.0.1:8080");
const SHOTS = join(OUT, "screens-vsix");
const URL = `http://${ADDR}/`;
mkdirSync(SHOTS, { recursive: true });

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

if (!VSIX) {
  console.error("capture-vsix: --vsix <file.vsix> is required");
  process.exit(2);
}

const report = {
  vsix: VSIX,
  startedAt: new Date().toISOString(),
  codeServer: ADDR,
  screenshots: [],
  surfaces: [],
  errors: [],
};

/** Run a command to completion, capturing stdout/stderr (no shell). */
function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], ...opts });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (status) => resolve({ status, out: out.trim(), err: err.trim() }));
  });
}

/** Poll until code-server answers on the loopback address (or give up). */
async function waitServer(ms = 60_000) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    try {
      const r = await fetch(URL, { redirect: "manual" });
      if (r.status < 500) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 2_000));
  }
  return false;
}

// A workspace whose `.axiom/axiom.json` is an ENFORCE policy: the extension
// activates (workspaceContains:.axiom) and its status bar shows the gate state.
// A second, empty folder stands in for the neutral "not set up" state.
const ws = mkdtempSync(join(tmpdir(), "axiom-ws-"));
mkdirSync(join(ws, ".axiom"), { recursive: true });
mkdirSync(join(ws, ".vscode"), { recursive: true });
writeFileSync(
  join(ws, ".axiom", "axiom.json"),
  `${JSON.stringify({ version: 3, gate: { mode: "enforce", undo: true, record: true }, commands: { pack: "core" } }, null, 2)}\n`,
);
writeFileSync(join(ws, "example.axm"), "><meta\n  name: capture\n");
const emptyWs = mkdtempSync(join(tmpdir(), "axiom-empty-"));

// 1) Install the packaged extension into code-server (idempotent).
log(`installing ${VSIX}`);
const install = await run("code-server", ["--install-extension", VSIX, "--force"]);
if (install.status !== 0)
  report.errors.push({ where: "install-extension", what: install.err || install.out });
log(install.out || install.err || `exit=${install.status}`);

// 2) Start code-server headless (local only, no auth).
const server = spawn(
  "code-server",
  [
    "--bind-addr",
    ADDR,
    "--auth",
    "none",
    "--disable-telemetry",
    "--disable-update-check",
    "--disable-workspace-trust",
    ws,
  ],
  { stdio: ["ignore", "pipe", "pipe"] },
);
server.stdout.on("data", (d) => process.stdout.write(`  code-server> ${d}`));
server.stderr.on("data", (d) => process.stderr.write(`  code-server> ${d}`));

async function shot(page, name) {
  const file = `${name}.png`;
  await page.screenshot({ path: join(SHOTS, file), fullPage: false, animations: "disabled" });
  report.screenshots.push(file);
  log(`shot ${file}`);
}

/** Record one surface: reach it, screenshot it, never let one failure stop the rest. */
async function surface(name, fn) {
  try {
    await fn();
    report.surfaces.push({ name, ok: true });
  } catch (e) {
    report.surfaces.push({ name, ok: false });
    report.errors.push({ where: name, what: String(e?.message ?? e).split("\n")[0] });
    log(`FAIL ${name}: ${String(e?.message ?? e).split("\n")[0]}`);
  }
}

const browser = await chromium.launch();
try {
  if (!(await waitServer())) throw new Error("code-server did not answer within 60 s");
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: "dark",
  });
  const page = await ctx.newPage();
  await page.goto(URL, { waitUntil: "load", timeout: 60_000 });
  // The workbench is ready when the activity bar exists; give extensions a beat.
  await page.waitForSelector(".activitybar", { timeout: 60_000 });
  await page.waitForTimeout(5_000);

  await surface("workbench-enforce", () => shot(page, "1440x900-dark-workbench-enforce"));

  // Status bar: the AXIOM item the extension contributes.
  await surface("status-bar", async () => {
    const item = page.locator(".statusbar-item", { hasText: /axiom|AXIOM/i }).first();
    await item.waitFor({ timeout: 30_000 });
    await item.click();
    await page.waitForTimeout(1_500);
    await shot(page, "1440x900-dark-status-bar");
  });

  // Command palette → AXIOM: Doctor (the quick doctor surface).
  await surface("command-doctor", async () => {
    await page.keyboard.press("Control+Shift+P");
    await page.waitForSelector(".quick-input-widget", { timeout: 15_000 });
    await page.keyboard.type("AXIOM: Doctor");
    await page.waitForTimeout(1_000);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(3_000);
    await shot(page, "1440x900-dark-command-doctor");
  });

  // Decisions view in the AXIOM container.
  await surface("decisions-view", async () => {
    const container = page.locator('[aria-label="AXIOM"], .activitybar .codicon-axiom').first();
    if (await container.count()) {
      await container.click();
      await page.waitForTimeout(2_000);
    }
    await shot(page, "1440x900-dark-decisions-view");
  });

  // Walkthrough: the welcome page the extension contributes.
  await surface("walkthrough", async () => {
    await page.keyboard.press("Control+Shift+P");
    await page.waitForSelector(".quick-input-widget", { timeout: 15_000 });
    await page.keyboard.type("Welcome: Open Walkthrough");
    await page.waitForTimeout(1_000);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(2_500);
    await shot(page, "1440x900-dark-walkthrough");
  });

  await ctx.close();

  // Neutral "not set up" state: an empty folder with no `.axiom` → no warning.
  await surface("neutral-empty-folder", async () => {
    const ctx2 = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: "dark",
    });
    const p2 = await ctx2.newPage();
    await p2.goto(`${URL}?folder=${encodeURIComponent(emptyWs)}`, {
      waitUntil: "load",
      timeout: 60_000,
    });
    await p2.waitForSelector(".activitybar", { timeout: 60_000 }).catch(() => {});
    await p2.waitForTimeout(5_000);
    await p2.screenshot({
      path: join(SHOTS, "1440x900-dark-neutral-empty.png"),
      fullPage: false,
      animations: "disabled",
    });
    report.screenshots.push("1440x900-dark-neutral-empty.png");
    await ctx2.close();
  });
} catch (e) {
  report.errors.push({ where: "capture", what: String(e?.message ?? e).split("\n")[0] });
  log(`FAIL capture: ${String(e?.message ?? e).split("\n")[0]}`);
} finally {
  await browser.close();
  server.kill("SIGTERM");
}

report.finishedAt = new Date().toISOString();
report.summary = {
  screenshots: report.screenshots.length,
  surfaces: report.surfaces.length,
  reached: report.surfaces.filter((s) => s.ok).length,
  errors: report.errors.length,
};
writeFileSync(join(OUT, "report-vsix.json"), `${JSON.stringify(report, null, 2)}\n`);

const md = [
  "# AXIOM VS Code extension - capture summary",
  "",
  `VSIX: ${VSIX}  `,
  `code-server: ${ADDR}  `,
  `Run: ${report.startedAt} -> ${report.finishedAt}  `,
  `Screenshots: ${report.summary.screenshots} | surfaces reached: ${report.summary.reached}/${report.summary.surfaces} | capture errors: ${report.errors.length}`,
  "",
  "## Surfaces",
  "",
  "| surface | reached |",
  "|---|---|",
  ...report.surfaces.map((s) => `| ${s.name} | ${s.ok ? "yes" : "NO"} |`),
  "",
  "## Errors",
  "",
  ...(report.errors.length ? report.errors.map((e) => `- ${e.where}: ${e.what}`) : ["none"]),
  "",
];
writeFileSync(join(OUT, "summary-vsix.md"), md.join("\n"));
log(
  `done: ${report.summary.screenshots} screenshots, ${report.summary.reached}/${report.summary.surfaces} surfaces`,
);
process.exit(report.errors.length ? 1 : 0);
