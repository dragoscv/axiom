#!/usr/bin/env node
/**
 * site-a11y — run axe over the BUILT AXIOM docs site, every page x light/dark, so
 * the accessibility class the cloud capture caught (two serious
 * `scrollable-region-focusable` findings that only appeared once the web font
 * replaced the fallback) fails in CI instead of needing a GCE VM to notice it.
 *
 *   node scripts/site-a11y.mjs --check-only [--site-dist <dir>]
 *       Validate the page list against scripts/visual-cloud/capture.mjs, the axe
 *       tag set, and that <dir>/index.html exists. No browser, no network. This is
 *       the mode to run on the workstation.
 *
 *   node scripts/site-a11y.mjs [--site-dist <dir>]
 *       Serve <dir> from a tiny in-script http server and run axe on every page in
 *       both themes at 1440x900. Exit 1 on ANY violation, 0 when clean.
 *
 * Deliberately NOT `scripts/check-*.mjs`: run-guards.mjs auto-discovers that glob
 * and would run it in-process on every pass, failing for lack of a browser.
 *
 * `playwright` and `@axe-core/playwright` are ROOT devDeps (through the pnpm
 * catalog) pinned to the same versions scripts/visual-cloud/run.mjs installs on
 * the VM (PW_VERSION / AXE_VERSION), so the two paths cannot disagree.
 */
import { existsSync, readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CAPTURE = join(ROOT, "scripts", "visual-cloud", "capture.mjs");
/** The Astro config whose injected script tags overflowing regions AND marks the page settled. */
const SITE_CONFIG = join(ROOT, "apps", "site", "astro.config.mjs");
/** `document.documentElement.dataset.<this>` — set at the end of EVERY scroll-tagging pass. */
const SCROLL_READY_FLAG = "axScrollReady";
/** Bound on the wait for a settled page: generous for a cold font load, short enough to fail loudly. */
const SCROLL_READY_TIMEOUT_MS = 15_000;

/** The page set the cloud capture walks — --check-only enforces it matches capture.mjs. */
const PAGES = [
  "/",
  "/getting-started/quickstart/",
  "/getting-started/hooks/",
  "/concepts/pipeline/",
  "/guides/apply/",
  "/guides/undo/",
  "/reference/cli/",
  "/reference/mcp-tools/",
  "/reference/error-codes/",
  "/reference/profiles/",
  "/integration/vscode/",
  "/integration/harnesses/",
  "/privacy/",
  "/licences/",
  "/this-page-does-not-exist-axiom-visual/",
];
const THEMES = ["light", "dark"];
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];
const VIEWPORT = { width: 1440, height: 900 };
const IMPACTS = ["critical", "serious", "moderate", "minor"];

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
};
const NOT_FOUND = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>404</title></head><body><main><h1>404 — not found</h1></main></body></html>`;

const USAGE = `site-a11y — axe pass over the built docs site

Usage:
  node scripts/site-a11y.mjs --check-only [--site-dist <dir>]
      Validate the page list and axe tags against scripts/visual-cloud/capture.mjs
      and that <dir>/index.html exists. No browser, no network. Exit 0/1.

  node scripts/site-a11y.mjs [--site-dist <dir>]
      Serve <dir> on a local http server and run axe (${AXE_TAGS.join(", ")}) on
      every page x {${THEMES.join(", ")}} at ${VIEWPORT.width}x${VIEWPORT.height}. Exit 1 on any
      violation. Waits for the page's settled scroll-tagging marker and \`document.fonts.ready\`
      before measuring. Needs \`playwright\` + \`@axe-core/playwright\` (root devDeps) and
      \`npx playwright install chromium\` for the browser.

Options:
  --site-dist <dir>   built site root (default apps/site/dist)
  --check-only        validate only; do not launch a browser
  --help              print this help`;

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? (argv[i + 1] ?? fallback) : fallback;
};
const CHECK_ONLY = argv.includes("--check-only");
const HELP = argv.includes("--help") || argv.includes("-h");
const SITE_DIST = resolve(ROOT, opt("site-dist", join("apps", "site", "dist")));

const rel = (p) => relative(ROOT, p).split(sep).join("/");

/** Read a `const NAME = [ "a", "b" ]` string array out of a source file (null when absent). */
function parseConstArray(text, name) {
  const m = new RegExp(`const\\s+${name}\\s*=\\s*\\[([\\s\\S]*?)\\]`).exec(text);
  if (!m) return null;
  const out = [...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]);
  return out.length ? out : null;
}

function checkOnly() {
  const problems = [];
  const captureText = existsSync(CAPTURE) ? readFileSync(CAPTURE, "utf8") : "";
  const capturePages = parseConstArray(captureText, "PAGES");
  const captureTags = parseConstArray(captureText, "AXE_TAGS");

  if (!capturePages) {
    problems.push(`${rel(CAPTURE)}: could not find the \`PAGES\` array — the parser has drifted`);
  } else if (capturePages.join("\n") !== PAGES.join("\n")) {
    problems.push(
      `page list drift — capture.mjs has ${capturePages.length} pages, site-a11y has ${PAGES.length}; they must be identical`,
    );
  }

  if (!captureTags) {
    problems.push(
      `${rel(CAPTURE)}: could not find the \`AXE_TAGS\` array — the parser has drifted`,
    );
  } else if (captureTags.join(",") !== AXE_TAGS.join(",")) {
    problems.push(
      `axe tag drift — capture.mjs [${captureTags.join(", ")}] vs site-a11y [${AXE_TAGS.join(", ")}]`,
    );
  }

  if (!existsSync(join(SITE_DIST, "index.html"))) {
    problems.push(
      `${rel(SITE_DIST)}/index.html is missing — run \`pnpm --filter @codai/axiom-site build\` first`,
    );
  }

  // The page must mark a settled scroll-tagging pass, and THIS script must wait for that marker
  // before axe — otherwise the pass runs after the measurement and the CI sees what the cloud
  // capture never did (the 2026-11-29 split: cloud 0, CI 1 on /reference/error-codes/).
  const siteConfig = existsSync(SITE_CONFIG) ? readFileSync(SITE_CONFIG, "utf8") : "";
  if (!siteConfig.includes(SCROLL_READY_FLAG)) {
    problems.push(
      `${rel(SITE_CONFIG)} no longer marks the page settled (\`${SCROLL_READY_FLAG}\`): axe could sample before the scroll-tagging pass`,
    );
  }
  const self = readFileSync(fileURLToPath(import.meta.url), "utf8");
  if (!self.includes("await waitForScrollSettled(page)")) {
    problems.push("site-a11y no longer WAITS for the page's settled marker before running axe");
  }

  if (problems.length) {
    for (const p of problems) console.error(`FAIL  site-a11y: ${p}`);
    process.exit(1);
  }

  console.log("site-a11y --check-only");
  console.log(`  page list : ${PAGES.length} pages, identical to ${rel(CAPTURE)}`);
  console.log(`  axe tags  : ${AXE_TAGS.join(", ")}, identical to ${rel(CAPTURE)}`);
  console.log(`  site dist : ${rel(SITE_DIST)} (index.html present)`);
  console.log(`  readiness : page marks \`${SCROLL_READY_FLAG}\`; axe waits for it + loaded fonts`);
  console.log("  pages:");
  for (const p of PAGES) console.log(`    ${p}`);
  console.log(
    `\nOK    site-a11y: ${PAGES.length} pages, page list and axe tags match the cloud capture`,
  );
  process.exit(0);
}

/** Map a request path to a file under `dist` (directories -> index.html, `.html` fallback). */
async function resolveFile(dist, pathname) {
  if (pathname.includes("..")) return null;
  const rel0 = pathname.replace(/^\/+/, "");
  const candidates = [];
  if (rel0 === "" || pathname.endsWith("/")) {
    candidates.push(join(dist, rel0, "index.html"));
  } else {
    candidates.push(join(dist, rel0));
    candidates.push(join(dist, rel0, "index.html"));
    if (!extname(rel0)) candidates.push(join(dist, `${rel0}.html`));
  }
  for (const c of candidates) {
    try {
      const s = await stat(c);
      if (s.isFile()) return c;
      if (s.isDirectory() && existsSync(join(c, "index.html"))) return join(c, "index.html");
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

function startServer(dist) {
  return createServer(async (req, res) => {
    let pathname = "/";
    try {
      pathname = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
    } catch {
      /* keep "/" */
    }
    const file = await resolveFile(dist, pathname);
    if (file) {
      try {
        const body = await readFile(file);
        res.writeHead(200, {
          "content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream",
        });
        res.end(body);
        return;
      } catch {
        /* fall through to 404 */
      }
    }
    const notFound = join(dist, "404.html");
    let body = Buffer.from(NOT_FOUND);
    if (existsSync(notFound)) {
      try {
        body = await readFile(notFound);
      } catch {
        /* keep the built-in body */
      }
    }
    res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
    res.end(body);
  });
}

/**
 * Wait until the page's scroll-tagging pass has SETTLED, then let axe run.
 *
 * `apps/site/astro.config.mjs` injects a script that gives every overflowing table/diagram
 * `tabindex` + `aria-label`, and ENDS every run by setting `<html data-ax-scroll-ready="1">`.
 * That pass runs at DOMContentLoaded, on `load`, after `document.fonts.ready` and (debounced) on
 * resize, because a table is only wider than its column once the WEB FONT replaces the fallback —
 * the exact reason the cloud capture (settled) saw 0 violations where this CI pass saw 1
 * (docs/research/2026-11-29-rc4-visual-capture.md). `document.fonts.ready` alone is not enough:
 * it can resolve BEFORE a lazily-applied `@font-face` has even started loading, so the second
 * await (a fresh promise once the load begins) plus an explicit `status === "loaded"` check make
 * the font settle before the marker is trusted. Bounded, with a clear failure when it never comes.
 */
async function waitForScrollSettled(page) {
  try {
    await page.evaluate(async () => {
      if (document.fonts === undefined) return;
      await document.fonts.ready;
      await document.fonts.ready;
    });
    await page.waitForFunction(
      (flag) =>
        document.documentElement.dataset[flag] === "1" &&
        (document.fonts === undefined || document.fonts.status === "loaded"),
      SCROLL_READY_FLAG,
      { timeout: SCROLL_READY_TIMEOUT_MS },
    );
  } catch {
    throw new Error(
      `the page never marked itself settled (\`${SCROLL_READY_FLAG}\`) with fonts loaded within ` +
        `${SCROLL_READY_TIMEOUT_MS} ms — the tagScrollable pass in apps/site/astro.config.mjs did not ` +
        "run, so axe would have sampled mid-flight (rule: scrollable-region-focusable)",
    );
  }
}

async function run() {
  if (!existsSync(join(SITE_DIST, "index.html"))) {
    console.error(
      `site-a11y: ${rel(SITE_DIST)} has no index.html — run \`pnpm --filter @codai/axiom-site build\` first`,
    );
    process.exit(2);
  }

  const { chromium } = await import("playwright");
  const { default: AxeBuilder } = await import("@axe-core/playwright");

  const server = startServer(SITE_DIST);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}/`;
  console.log(`site-a11y: serving ${rel(SITE_DIST)} at ${base}`);

  const results = [];
  const browser = await chromium.launch();
  try {
    for (const theme of THEMES) {
      const context = await browser.newContext({
        viewport: VIEWPORT,
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      await context.addInitScript((t) => {
        try {
          localStorage.setItem("starlight-theme", t);
        } catch {
          /* storage blocked */
        }
      }, theme);
      for (const path of PAGES) {
        const page = await context.newPage();
        try {
          await page.goto(new URL(path.replace(/^\//, ""), base).href, {
            waitUntil: "networkidle",
            timeout: 45_000,
          });
          await waitForScrollSettled(page);
          const r = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
          results.push({ path, theme, violations: r.violations });
        } catch (e) {
          results.push({ path, theme, error: String(e?.message ?? e).split("\n")[0] });
        } finally {
          await page.close();
        }
      }
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }

  const rules = new Map();
  let total = 0;
  let errors = 0;
  for (const r of results) {
    if (r.error) errors++;
    r.byImpact = {};
    for (const v of r.violations ?? []) {
      const impact = v.impact ?? "unknown";
      r.byImpact[impact] = (r.byImpact[impact] ?? 0) + 1;
      total++;
      const key = `${v.id}\t${impact}\t${v.help}`;
      const rule = rules.get(key) ?? { id: v.id, impact, help: v.help, runs: 0, targets: [] };
      rule.runs++;
      // Name the offending nodes: a CI table that only says "1 serious" forces a second run to
      // find the element, and this gate is meant to be actionable from its own log.
      for (const node of v.nodes ?? []) {
        for (const target of node.target ?? []) {
          if (typeof target === "string" && !rule.targets.includes(target)) {
            rule.targets.push(target);
          }
        }
      }
      rules.set(key, rule);
    }
  }

  console.log(
    `\nsite-a11y: ${PAGES.length} pages x ${THEMES.length} themes @ ${VIEWPORT.width}x${VIEWPORT.height} (${AXE_TAGS.join(", ")})`,
  );
  console.log(`\n| page | theme | ${IMPACTS.join(" | ")} | status |`);
  console.log(`|---|---|${IMPACTS.map(() => "---").join("|")}|---|`);
  for (const r of results) {
    console.log(
      `| ${r.path} | ${r.theme} | ${IMPACTS.map((i) => r.byImpact[i] ?? 0).join(" | ")} | ${r.error ? `error: ${r.error}` : "ok"} |`,
    );
  }

  const top = [...rules.values()].sort((a, b) => b.runs - a.runs).slice(0, 10);
  if (top.length) {
    console.log("\n| rule | impact | runs | help | first targets |");
    console.log("|---|---|---|---|---|");
    for (const r of top) {
      const targets = r.targets
        .slice(0, 3)
        .map((t) => `\`${t}\``)
        .join(" ");
      console.log(`| ${r.id} | ${r.impact} | ${r.runs} | ${r.help} | ${targets} |`);
    }
  }

  const failed = total > 0 || errors > 0;
  console.log(
    `\nsite-a11y: ${PAGES.length} pages x ${THEMES.length} themes, ${total} violations${errors ? `, ${errors} load errors` : ""}`,
  );
  process.exit(failed ? 1 : 0);
}

if (HELP) {
  console.log(USAGE);
  process.exit(0);
}
if (CHECK_ONLY) checkOnly();
else await run();
