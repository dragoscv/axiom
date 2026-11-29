#!/usr/bin/env node
/**
 * check-contrast — compute the WCAG 2.2 contrast of every colour pair the site fixes (the hero
 * SVG labels, the search placeholder and mobile Cancel button, link text and underline, aside
 * links, the sidebar current item, inline code, the hero button and the OG card labels) and fail
 * if any pair is below its threshold (4.5:1 normal text, 3:1 large text / UI).
 *
 * The palette is read from src/styles/custom.css, so this is not a self-comparing table: change a
 * token and the numbers move; drop one below the line and the check fails. The OG card is parsed
 * from the SVG that the site actually renders. Aside tints are Starlight's own `-low` values
 * (all four variants, hsl(hue, sat, L) at L 90% light / L 22% dark), computed for the worst hue.
 *
 * Run: node apps/site/scripts/check-contrast.mjs   (exit 1 on any failing pair)
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SITE_ROOT = join(here, "..");
const css = readFileSync(join(SITE_ROOT, "src", "styles", "custom.css"), "utf8");
const og = readFileSync(join(SITE_ROOT, "src", "assets", "brand", "og-image.svg"), "utf8");

// --- colour maths ---------------------------------------------------------------------------

/** Parse `#rgb` / `#rrggbb`, `rgb(r g b[/ a])`, `hsl(h s% l%)` into { r, g, b } 0..255. */
function parseColor(value) {
  const v = value.trim();
  let m;
  if ((m = v.match(/^#([0-9a-f]{3})$/i))) {
    const [r, g, b] = m[1].split("").map((c) => Number.parseInt(c + c, 16));
    return { r, g, b };
  }
  if ((m = v.match(/^#([0-9a-f]{6})$/i))) {
    const n = Number.parseInt(m[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }
  if ((m = v.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i))) {
    return { r: +m[1], g: +m[2], b: +m[3] };
  }
  if ((m = v.match(/^hsl\(\s*([\d.]+)[\s,]+([\d.]+)%[\s,]+([\d.]+)%\s*\)$/i))) {
    return hslToRgb(+m[1], +m[2], +m[3]);
  }
  throw new Error(`cannot parse colour: ${value}`);
}

function hslToRgb(h, s, l) {
  s /= 100;
  l /= 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = (h % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const m = l - c / 2;
  const [r1, g1, b1] =
    hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
  return { r: (r1 + m) * 255, g: (g1 + m) * 255, b: (b1 + m) * 255 };
}

function luminance({ r, g, b }) {
  const f = (c) => {
    const x = c / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(fg, bg) {
  const a = luminance(parseColor(fg));
  const b = luminance(parseColor(bg));
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

// --- tokens ---------------------------------------------------------------------------------

function block(selector) {
  const re = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([\\s\\S]*?)\\n\\}`, "m");
  const m = css.match(re);
  if (!m) throw new Error(`token block not found in custom.css: ${selector}`);
  const out = {};
  for (const line of m[1].split("\n")) {
    const mm = line.match(/^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/i);
    if (mm) out[mm[1]] = mm[2].trim();
  }
  return out;
}

const base = block(":root");
const light = { ...base, ...block(':root[data-theme="light"]') };
const dark = { ...base, ...block(':root[data-theme="dark"]') };

/** Resolve `var(--x)` chains (tokens may reference other tokens). */
function resolve(scope, name, seen = new Set()) {
  if (seen.has(name)) throw new Error(`token cycle at ${name}`);
  seen.add(name);
  const raw = scope[name];
  if (raw === undefined) throw new Error(`missing token ${name}`);
  const v = raw.match(/^var\((--[a-z0-9-]+)\)$/i);
  return v ? resolve(scope, v[1], seen) : raw;
}

// Starlight aside tints: `-low` at L 90% light / L 22% dark. Test the four variant hues.
const ASIDE_HUES = [25, 210, 275, 0];
const asideTint = (theme) =>
  ASIDE_HUES.map((h) => `hsl(${h}, ${theme === "light" ? 88 : 39}%, ${theme === "light" ? 90 : 22}%)`);

// --- pairs ----------------------------------------------------------------------------------

/** [ group, label, fg, bg, min ] */
function pairsFor(themeName, t) {
  const aside = asideTint(themeName);
  const worstAside = (fg) => aside.map((bg) => ({ bg, ratio: contrast(fg, bg) })).sort((a, b) => a.ratio - b.ratio)[0];
  const t7 = {
    ink: resolve(t, "--ax-ink"),
    paper: resolve(t, "--ax-paper"),
    paper2: resolve(t, "--ax-paper-2"),
    seal: resolve(t, "--ax-seal"),
    sealDeep: resolve(t, "--ax-seal-deep"),
    sealTint: resolve(t, "--ax-seal-tint"),
    onSeal: resolve(t, "--ax-on-seal"),
    link: resolve(t, "--ax-link"),
    underline: resolve(t, "--ax-link-underline"),
    gray2: resolve(t, "--sl-color-gray-2"),
    gray3: resolve(t, "--sl-color-gray-3"),
    gray6: resolve(t, "--sl-color-gray-6"),
  };
  const a = worstAside(t7.sealDeep);
  return [
    ["hero SVG", "node label (ink on card)", t7.ink, t7.paper2, 4.5],
    ["hero SVG", "seal label (seal-deep on card)", t7.link, t7.paper2, 4.5],
    ["hero SVG", "caption (gray-2 on paper)", t7.gray2, t7.paper, 4.5],
    ["hero SVG", "connector line (gray-3 on paper)", t7.gray3, t7.paper, 3],
    ["search", "placeholder (gray-3 on paper)", t7.gray3, t7.paper, 4.5],
    ["search", "mobile Cancel (link on paper)", t7.link, t7.paper, 4.5],
    ["links", "link text (link on paper)", t7.link, t7.paper, 4.5],
    ["links", "link underline (underline on paper)", t7.underline, t7.paper, 3],
    ["links", `aside link (seal-deep on worst tint ${a.bg})`, t7.sealDeep, a.bg, 4.5],
    ["nav", "sidebar current (seal-deep on tint)", t7.sealDeep, t7.sealTint, 4.5],
    ["code", "inline code (ink on gray-6)", t7.ink, t7.gray6, 4.5],
    ["button", "hero primary (on-seal on seal)", t7.onSeal, t7.seal, 4.5],
  ];
}

// OG card: every text fill in the SVG against the paper background (skip bg + near-black title).
const OG_PAPER = "#fbf7ef";
function ogPairs() {
  const fills = new Set([...og.matchAll(/fill="(#[0-9a-fA-F]{3,6})"/g)].map((m) => m[1].toLowerCase()));
  const skip = new Set([OG_PAPER, "#1c1917"]); // background + the high-contrast AXIOM wordmark
  const out = [];
  for (const f of [...fills].sort()) {
    if (skip.has(f)) continue;
    out.push(["OG card", `text fill ${f} on paper`, f, OG_PAPER, 4.5]);
  }
  return out;
}

// --- run ------------------------------------------------------------------------------------

const rows = [
  ...pairsFor("light", light).map((p) => ["light", ...p]),
  ...pairsFor("dark", dark).map((p) => ["dark", ...p]),
  ...ogPairs().map((p) => ["og", ...p]),
];

const pad = (s, n) => String(s).padEnd(n);
console.log(`AXIOM site contrast table (WCAG 2.2 AA: 4.5:1 text, 3:1 UI)`);
console.log(`${pad("theme", 6)}${pad("group", 10)}${pad("pair", 52)}${pad("ratio", 8)}min  verdict`);
let failures = 0;
for (const [theme, group, label, fg, bg, min] of rows) {
  const ratio = contrast(fg, bg);
  const ok = ratio + 1e-9 >= min;
  if (!ok) failures++;
  console.log(
    `${pad(theme, 6)}${pad(group, 10)}${pad(label, 52)}${pad(ratio.toFixed(2), 8)}${pad(min.toFixed(1), 5)}${ok ? "PASS" : "FAIL"}`,
  );
}
if (failures > 0) {
  console.error(`\ncheck-contrast: ${failures} of ${rows.length} pair(s) below threshold`);
  process.exit(1);
}
console.error(`\nOK    check-contrast: all ${rows.length} pairs clear WCAG 2.2 AA`);
