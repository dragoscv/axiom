#!/usr/bin/env node
/**
 * Visual + accessibility pass over the AXIOM docs site. Runs ON THE CLOUD VM
 * (scripts/visual-cloud/vm-run.sh), never on the workstation.
 *
 *   node capture.mjs --base <url ending in /> --out <dir>
 *
 * Writes <out>/screens/*.png, <out>/report.json, <out>/summary.md and exits 0 when every
 * capture succeeded (axe violations are reported, not fatal), 1 otherwise.
 * Depends on `playwright` and `@axe-core/playwright`, installed on the VM
 * at pinned versions by vm-run.sh — not repo dependencies.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "playwright";

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const BASE = arg("base", "https://dragoscv.github.io/axiom/").replace(/\/?$/, "/");
const OUT = arg("out", "out");
const SHOTS = join(OUT, "screens");
mkdirSync(SHOTS, { recursive: true });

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
const VIEWPORTS = [
  { name: "390x844", width: 390, height: 844 },
  { name: "1440x900", width: 1440, height: 900 },
  { name: "3440x1440", width: 3440, height: 1440 },
];
const THEMES = ["light", "dark"];
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];
const AXE_VIEWPORT = "1440x900";

// SITE capture targets derived from the design audit (S-1425 in PLAN.md,
// docs/research/2026-11-11-reality-check-2.md "design" row). Each entry names
// the audit finding and the capture that proves it, so report.json can be read
// against the audit row by row instead of by comparing PNGs by eye. The main
// viewport/theme loop already covers the pages; the two extra passes below
// (forced-colors and no-JS) cover the findings the default pass cannot.
const DESIGN_TARGETS = [
  { finding: "hero SVG labels", capture: "1440x900-<theme>-home + urnav-hero" },
  { finding: "search placeholder", capture: "<vp>-<theme>-search-open" },
  { finding: "mobile Cancel", capture: "390x844-<theme>-mobile-menu-open" },
  { finding: "link underline", capture: "1440x900-<theme>-guides__apply + guides__undo" },
  { finding: "aside links", capture: "1440x900-<theme>-reference__cli (sidebar visible)" },
  { finding: "OG text", capture: "assets/brand/og-image.svg (built, not a page)" },
  { finding: "mobile hero", capture: "390x844-<theme>-home" },
  { finding: "scrollable diagrams", capture: "1440x900-<theme>-concepts__pipeline (mermaid)" },
  { finding: "per-theme theme-color", capture: "report.json pages[].status + source meta" },
  { finding: "custom 404", capture: "<vp>-<theme>-this-page-does-not-exist-axiom-visual" },
  { finding: "no-JS fallbacks", capture: "design-nojs-1440x900-<theme>-*" },
  { finding: "forced-colors rules", capture: "design-forced-colors-1440x900-<theme>-*" },
  {
    finding: "brand kit (dark mark, small mark, icons)",
    capture: "assets/brand/* (built, not a page)",
  },
  { finding: "privacy and licences pages", capture: "<vp>-<theme>-privacy + licences" },
];
const DESIGN_PAGES = ["/", "/privacy/", "/licences/", "/this-page-does-not-exist-axiom-visual/"];

const url = (p) => new URL(p.replace(/^\//, ""), BASE).href;
const slug = (p) => (p === "/" ? "home" : p.replace(/^\/|\/$/g, "").replace(/\//g, "__"));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const report = {
  base: BASE,
  startedAt: new Date().toISOString(),
  axeTags: AXE_TAGS,
  axeViewport: AXE_VIEWPORT,
  screenshots: [],
  errors: [],
  pages: [],
};

/** Wait until every mermaid block on the page has rendered its SVG (no-op when there are none). */
async function waitMermaid(page) {
  const blocks = await page.locator("pre.mermaid, .mermaid").count();
  if (!blocks) return 0;
  await page
    .waitForFunction(
      () => {
        const all = [...document.querySelectorAll("pre.mermaid, div.mermaid")];
        return all.length > 0 && all.every((el) => el.querySelector("svg"));
      },
      null,
      { timeout: 10_000 },
    )
    .catch(() =>
      report.errors.push({ where: page.url(), what: "mermaid did not render within 10 s" }),
    );
  return blocks;
}

async function open(context, path) {
  const page = await context.newPage();
  const res = await page.goto(url(path), { waitUntil: "networkidle", timeout: 45_000 });
  await page.evaluate(() => document.fonts?.ready);
  const mermaid = await waitMermaid(page);
  return { page, status: res?.status() ?? 0, mermaid };
}

async function shot(page, name, fullPage = true) {
  const file = `${name}.png`;
  await page.screenshot({ path: join(SHOTS, file), fullPage, animations: "disabled" });
  report.screenshots.push(file);
}

function newContext(browser, vp, theme) {
  return browser
    .newContext({
      viewport: { width: vp.width, height: vp.height },
      colorScheme: theme,
      reducedMotion: "reduce",
      deviceScaleFactor: 1,
      isMobile: vp.width < 600,
      hasTouch: vp.width < 600,
    })
    .then(async (ctx) => {
      await ctx.addInitScript((t) => {
        try {
          localStorage.setItem("starlight-theme", t);
        } catch {
          /* storage blocked */
        }
      }, theme);
      return ctx;
    });
}

async function axe(page, path, theme, status) {
  const r = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  const byImpact = {};
  for (const v of r.violations) {
    const k = v.impact ?? "unknown";
    if (!byImpact[k]) byImpact[k] = [];
    byImpact[k].push({
      id: v.id,
      help: v.help,
      helpUrl: v.helpUrl,
      nodes: v.nodes.length,
      targets: v.nodes.slice(0, 5).map((n) => n.target.join(" ")),
    });
  }
  report.pages.push({ path, theme, status, violations: r.violations.length, byImpact });
  log(`axe ${theme} ${path}: ${r.violations.length} rule(s) violated`);
}

const browser = await chromium.launch();
const designCaptures = [];
/** One extra pass for a design-audit finding: forced-colors or no-JS. */
async function designCapture(name, path, theme, { forcedColors = false, javaScript = true } = {}) {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
    forcedColors: forcedColors ? "active" : "none",
    javaScriptEnabled: javaScript,
  });
  await ctx.addInitScript((t) => {
    try {
      localStorage.setItem("starlight-theme", t);
    } catch {
      /* storage blocked */
    }
  }, theme);
  try {
    const page = await ctx.newPage();
    await page.goto(url(path), {
      waitUntil: javaScript ? "networkidle" : "load",
      timeout: 45_000,
    });
    await page.evaluate(() => document.fonts?.ready).catch(() => {});
    await page.screenshot({
      path: join(SHOTS, `${name}.png`),
      fullPage: true,
      animations: "disabled",
    });
    report.screenshots.push(`${name}.png`);
    designCaptures.push({ name, path, theme, forcedColors, javaScript });
    log(`shot ${name}`);
  } catch (e) {
    report.errors.push({ where: name, what: String(e?.message ?? e).split("\n")[0] });
    log(`FAIL ${name}: ${String(e?.message ?? e).split("\n")[0]}`);
  } finally {
    await ctx.close();
  }
}
try {
  for (const vp of VIEWPORTS) {
    for (const theme of THEMES) {
      const ctx = await newContext(browser, vp, theme);
      for (const path of PAGES) {
        const name = `${vp.name}-${theme}-${slug(path)}`;
        try {
          const { page, status, mermaid } = await open(ctx, path);
          await shot(page, name);
          log(`shot ${name} status=${status}${mermaid ? ` mermaid=${mermaid}` : ""}`);
          if (vp.name === AXE_VIEWPORT) await axe(page, path, theme, status);
          await page.close();
        } catch (e) {
          report.errors.push({ where: name, what: String(e?.message ?? e).split("\n")[0] });
          log(`FAIL ${name}: ${String(e?.message ?? e).split("\n")[0]}`);
        }
      }
      // Search dialog (Ctrl+K) on the home page, with a query so results render.
      const sname = `${vp.name}-${theme}-search-open`;
      try {
        const { page } = await open(ctx, "/");
        await page.keyboard.press("Control+k");
        const dialog = page.locator("site-search dialog[open], dialog[open]").first();
        await dialog.waitFor({ state: "visible", timeout: 10_000 });
        const input = dialog.locator("input").first();
        if (await input.count()) {
          await input.fill("rollback");
          await page
            .locator(".pagefind-ui__result")
            .first()
            .waitFor({ timeout: 10_000 })
            .catch(() =>
              report.errors.push({ where: sname, what: "no search results within 10 s" }),
            );
        }
        await shot(page, sname, false);
        log(`shot ${sname}`);
        await page.close();
      } catch (e) {
        report.errors.push({ where: sname, what: String(e?.message ?? e).split("\n")[0] });
        log(`FAIL ${sname}: ${String(e?.message ?? e).split("\n")[0]}`);
      }
      // Mobile navigation menu, only at the phone width. Opened on a docs page:
      // the home page uses Starlight's splash template, which has no sidebar toggle.
      if (vp.width < 600) {
        const mname = `${vp.name}-${theme}-mobile-menu-open`;
        try {
          const { page } = await open(ctx, "/getting-started/quickstart/");
          await page
            .locator(
              "button[popovertarget='starlight__sidebar'], starlight-menu-button button, button[aria-controls='starlight__sidebar']",
            )
            .first()
            .click({ timeout: 10_000 });
          // Current Starlight: native popover (#starlight__sidebar:popover-open); older: data attribute.
          await page.waitForFunction(
            () =>
              document.querySelector("#starlight__sidebar")?.matches?.(":popover-open") ||
              document.querySelector("[data-mobile-menu-expanded]") !== null,
            null,
            { timeout: 10_000 },
          );
          await page.waitForTimeout(300);
          await shot(page, mname, false);
          log(`shot ${mname}`);
          await page.close();
        } catch (e) {
          report.errors.push({ where: mname, what: String(e?.message ?? e).split("\n")[0] });
          log(`FAIL ${mname}: ${String(e?.message ?? e).split("\n")[0]}`);
        }
      }
      await ctx.close();
    }
  }

  // Design-audit passes (S-1425): forced-colors and no-JS on the pages the audit
  // names, at the axe viewport only (the full loop already covers normal modes).
  for (const theme of THEMES) {
    for (const path of DESIGN_PAGES) {
      const s = slug(path);
      await designCapture(`design-forced-colors-1440x900-${theme}-${s}`, path, theme, {
        forcedColors: true,
      });
      await designCapture(`design-nojs-1440x900-${theme}-${s}`, path, theme, { javaScript: false });
    }
  }
} finally {
  await browser.close();
}

// Summary: totals by impact and the most frequent rules across all page/theme runs.
const totals = {};
const rules = {};
for (const p of report.pages) {
  for (const [impact, list] of Object.entries(p.byImpact)) {
    totals[impact] = (totals[impact] ?? 0) + list.length;
    for (const v of list) {
      if (!rules[v.id]) rules[v.id] = { id: v.id, impact, help: v.help, pages: 0, nodes: 0 };
      const r = rules[v.id];
      r.pages += 1;
      r.nodes += v.nodes;
    }
  }
}
report.summary = {
  screenshots: report.screenshots.length,
  errors: report.errors.length,
  axeRuns: report.pages.length,
  violationsByImpact: totals,
  topRules: Object.values(rules)
    .sort((a, b) => b.pages - a.pages || b.nodes - a.nodes)
    .slice(0, 10),
};
// The design-audit target set (S-1425) and the extra passes that prove it.
report.designTargets = { findings: DESIGN_TARGETS, captures: designCaptures };
report.finishedAt = new Date().toISOString();
writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);

const IMPACTS = ["critical", "serious", "moderate", "minor"];
const md = [
  `# AXIOM docs visual + axe summary`,
  "",
  `Base: ${BASE}  `,
  `Run: ${report.startedAt} -> ${report.finishedAt}  `,
  `Screenshots: ${report.screenshots.length} | capture errors: ${report.errors.length} | axe runs: ${report.pages.length} (${AXE_TAGS.join(", ")} @ ${AXE_VIEWPORT})`,
  "",
  `## Violations by impact (rule x page)`,
  "",
  ...IMPACTS.map((i) => `- ${i}: ${totals[i] ?? 0}`),
  "",
  `## Per page`,
  "",
  `| page | theme | status | ${IMPACTS.join(" | ")} |`,
  `|---|---|---|${IMPACTS.map(() => "---").join("|")}|`,
  ...report.pages.map(
    (p) =>
      `| ${p.path} | ${p.theme} | ${p.status} | ${IMPACTS.map((i) => p.byImpact[i]?.length ?? 0).join(" | ")} |`,
  ),
  "",
  `## Top rules`,
  "",
  `| rule | impact | pages | nodes | help |`,
  `|---|---|---|---|---|`,
  ...report.summary.topRules.map(
    (r) =>
      `| ${r.id} | ${r.impact} | ${r.pages} | ${r.nodes} | ${r.help.replace(/\\/g, "\\\\").replace(/\|/g, "\\|")} |`,
  ),
  "",
  `## Capture errors`,
  "",
  ...(report.errors.length ? report.errors.map((e) => `- ${e.where}: ${e.what}`) : ["none"]),
  "",
  `## Design-audit targets (S-1425)`,
  "",
  `Each finding maps to the capture that proves it; the extra ".png" passes are`,
  `"design-forced-colors-..." and "design-nojs-..." (${designCaptures.length} extra screenshots).`,
  "",
  `| finding | capture |`,
  `|---|---|`,
  ...DESIGN_TARGETS.map((t) => `| ${t.finding} | ${t.capture} |`),
  "",
];
writeFileSync(join(OUT, "summary.md"), md.join("\n"));
log(
  `done: ${report.screenshots.length} screenshots, ${report.errors.length} errors, axe by impact ${JSON.stringify(totals)}`,
);
process.exit(report.errors.some((e) => !/mermaid|search results/.test(e.what)) ? 1 : 0);
