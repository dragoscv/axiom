#!/usr/bin/env node
/**
 * sync-docs — copy `docs/**` (except `archive/` and `research/`) into `src/content/docs/`, inject Starlight
 * frontmatter, rewrite relative `.md` links to site routes, and emit the static extras
 * (brand assets, favicon, og.png, llms.txt, llms-full.txt, install.sh, install.ps1).
 *
 * `research/` is working material (dated notes that quote local machine paths); it stays in the
 * repository and links to it resolve to the GitHub blob view. Any remaining Windows home-directory
 * path (`C:\Users\<name>`) is redacted to `<home>` before publishing (Unix examples such as
 * `/home/ci/repo` are illustrative and stay).
 *
 * Deterministic: the same `docs/` tree always produces byte-identical output. Runs before
 * `astro dev` / `astro build` (see package.json scripts).
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SITE_ROOT = resolve(here, "..");
const REPO_ROOT = resolve(SITE_ROOT, "..", "..");
const DOCS_SRC = join(REPO_ROOT, "docs");
const BRAND_SRC = join(REPO_ROOT, "assets", "brand");
const SCHEMAS_SRC = join(REPO_ROOT, "packages", "schema", "schemas");
const CONTENT_OUT = join(SITE_ROOT, "src", "content", "docs");
const PUBLIC_OUT = join(SITE_ROOT, "public");
/** JSON Schemas are served at the `$id` they carry: `<site>/axiom/schemas/v3/<Kind>.schema.json`. */
const SCHEMAS_OUT = join(PUBLIC_OUT, "schemas", "v3");
const ASSETS_OUT = join(SITE_ROOT, "src", "assets");
/** Site-owned brand kit: dark mark, small mark, corrected OG card. Overlays the repo brand. */
const SITE_BRAND = join(SITE_ROOT, "src", "assets", "brand");

const SITE_URL = "https://dragoscv.github.io";
const BASE = "/axiom";
const REPO_URL = "https://github.com/dragoscv/axiom";
/** Top-level docs/ directories that are never published (site pages, llms.txt, llms-full.txt). */
const EXCLUDE_DIRS = new Set(["archive", "research"]);
const LANDING = "index.mdx"; // hand-written, never touched by this script
/** Hand-written pages beside the generated content: they must survive a sync (step 1 rm). */
const KEEP = new Set([LANDING, "404.mdx", "privacy.mdx", "licences.mdx"]);
/**
 * `docs/spec/**` pages are published at the exact URIs AXIOM writes into statements
 * (`AXIOM_SPEC_BASE` in packages/canon/src/statement.ts), e.g. `/spec/build/plan@v2/` and
 * `/spec/attestation/agent-decision/v0.1/`. Astro's default slug would drop `@` and `.`, so these
 * pages get an explicit `slug` and their routes are not slugified.
 */
const VERBATIM_DIR = "spec";

/** Explicit sidebar order per directory. Anything not listed sorts after, alphabetically. */
const ORDER = {
  "getting-started": ["install", "quickstart", "hooks"],
  concepts: ["pipeline", "invariants", "trust-model", "cas", "glossary"],
  guides: [
    "apply",
    "checks",
    "command-rules",
    "sessions",
    "undo",
    "coordination",
    "human-confirm",
    "stats",
    "managed",
    "signing",
    "verify-tree",
    "sarif",
    "otel",
    "snapshot",
    "emitters",
    "migrate",
  ],
  reference: [
    "cli",
    "mcp-tools",
    "plan-format",
    "profiles",
    "error-codes",
    "axm-syntax",
    "versioning",
  ],
  integration: ["harnesses", "github-action", "vscode", "codai", "brivio", "metu", "agentq", "uvo"],
  design: ["v2-architecture", "decisions"],
  "spec/attestation/apply": ["v1"],
  "spec/attestation/agent-decision": ["v0.1"],
};
/** Section order for llms.txt / llms-full.txt. */
const SECTION_ORDER = [
  "",
  "getting-started",
  "concepts",
  "guides",
  "reference",
  "integration",
  "spec",
  "design",
];
const SECTION_LABEL = {
  "": "Start here",
  "getting-started": "Getting started",
  concepts: "Concepts",
  guides: "Guides",
  reference: "Reference",
  integration: "Integrations",
  spec: "Specifications",
  design: "Design",
};

// ---------------------------------------------------------------------------------------------
// helpers

/** Replace Windows home-directory paths (`C:\Users\<name>`, `C:/Users/<name>`) with `<home>`. */
function redactHome(text) {
  return text.replace(/[A-Za-z]:(\\\\?|\/)Users\1[^\\/\s"'`)]+/g, "<home>");
}

async function walkMd(dir, rel = "") {
  const out = [];
  const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name, "en"),
  );
  for (const e of entries) {
    const r = rel ? posix.join(rel, e.name) : e.name;
    if (e.isDirectory()) {
      if (!rel && EXCLUDE_DIRS.has(e.name)) continue;
      out.push(...(await walkMd(join(dir, e.name), r)));
    } else if (e.isFile() && e.name.endsWith(".md")) {
      out.push(r);
    }
  }
  return out;
}

/**
 * Mirror Astro's content-layer slug for one path segment (github-slugger semantics: lowercase,
 * drop punctuation such as `.`, spaces → `-`). `2026-09-19-v2.2-roadmap` → `2026-09-19-v22-roadmap`.
 */
function slugSegment(s) {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .replace(/ /g, "-");
}

/** docs-relative source path → site route (no base), e.g. `guides/apply.md` → `/guides/apply/`. */
function routeFor(relPath) {
  if (relPath === "README.md") return "/overview/";
  if (isVerbatim(relPath)) return `/${relPath.replace(/\.md$/, "")}/`;
  return `/${relPath.replace(/\.md$/, "").split("/").map(slugSegment).join("/")}/`;
}

function isVerbatim(relPath) {
  return relPath.split("/")[0] === VERBATIM_DIR;
}

function yamlString(s) {
  return JSON.stringify(s);
}

function sidebarOrder(relPath) {
  const dir = posix.dirname(relPath);
  const slug = posix.basename(relPath, ".md");
  const list = ORDER[dir] ?? [];
  const i = list.indexOf(slug);
  return i === -1 ? 100 : i + 1;
}

/**
 * Rewrite one markdown link target found in `srcRel` (docs-relative path of the file).
 * Returns the new target or the original when it must be left alone.
 */
function rewriteTarget(target, srcRel) {
  if (/^(https?:|mailto:|#)/i.test(target)) return target;
  const [pathPart, hash = ""] = target.split("#", 2);
  if (!pathPart) return target;
  // Only markdown files are rewritten; images, yml, ts etc. are left alone (Starlight
  // treats them as relative links, which the validator is told to ignore).
  if (!/\.md$/i.test(pathPart)) return target;

  const srcDir = posix.dirname(srcRel); // "" for README.md → "."
  const resolved = posix.normalize(posix.join(srcDir === "." ? "" : srcDir, pathPart));

  if (resolved.startsWith("../")) {
    // Escapes docs/ → point at GitHub blob view of the repo file.
    const repoRel = posix.normalize(posix.join("docs", resolved));
    return `${REPO_URL}/blob/main/${repoRel}${hash ? `#${hash}` : ""}`;
  }
  if (EXCLUDE_DIRS.has(resolved.split("/")[0])) {
    return `${REPO_URL}/blob/main/docs/${resolved}${hash ? `#${hash}` : ""}`;
  }
  if (!existsSync(join(DOCS_SRC, resolved))) {
    // Dangling relative link inside docs/ (e.g. v1 paths quoted in research notes) — keep it
    // resolvable as a GitHub link rather than a 404 on the site.
    return `${REPO_URL}/blob/main/docs/${resolved}${hash ? `#${hash}` : ""}`;
  }
  const route = `${BASE}${routeFor(resolved)}`;
  return hash ? `${route}#${hash.toLowerCase()}` : route;
}

/** Rewrite `](target)` occurrences outside fenced code blocks. */
function rewriteLinks(body, srcRel) {
  const lines = body.split("\n");
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    lines[i] = line.replace(/\]\(([^)\s]+)\)/g, (m, target) => {
      const next = rewriteTarget(target, srcRel);
      return next === target ? m : `](${next})`;
    });
  }
  return lines.join("\n");
}

/** Pull H1 (title) and the optional first italic summary line out of the body. */
function extractHeader(md, relPath) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length && lines[i].trim() === "") i++;
  const h1 = lines[i]?.match(/^#\s+(.+?)\s*$/);
  if (!h1) throw new Error(`${relPath}: first non-empty line must be an H1`);
  // Sidebar labels and <title> are plain text — drop inline-code backticks from the H1.
  const title = h1[1].replace(/`/g, "").replace(/\s+/g, " ").trim();
  i++;
  while (i < lines.length && lines[i].trim() === "") i++;
  let description;
  const italic = lines[i]?.match(/^\*([^*].*?)\*\s*$/);
  if (italic) {
    description = italic[1]
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1") // strip links
      .replace(/`/g, "")
      .replace(/\s+/g, " ")
      .trim();
    i++;
    while (i < lines.length && lines[i].trim() === "") i++;
  }
  return { title, description, body: lines.slice(i).join("\n").trimEnd() };
}

function frontmatter(fm) {
  const out = ["---"];
  for (const [k, v] of Object.entries(fm)) {
    if (v === undefined) continue;
    if (typeof v === "object" && v !== null) {
      out.push(`${k}:`);
      for (const [k2, v2] of Object.entries(v)) out.push(`  ${k2}: ${JSON.stringify(v2)}`);
    } else out.push(`${k}: ${typeof v === "string" ? yamlString(v) : String(v)}`);
  }
  out.push("---", "");
  return out.join("\n");
}

/** Strip markdown to plain-ish text for llms-full.txt (keep code fences intact). */
function plainBody(body) {
  return body.replace(/\]\((\/axiom\/[^)]*)\)/g, (_, p) => `](${SITE_URL}${p})`);
}

async function ensureDir(p) {
  await mkdir(p, { recursive: true });
}

async function writeLF(path, content) {
  await ensureDir(dirname(path));
  await writeFile(path, content.replace(/\r\n/g, "\n"), { encoding: "utf8" });
}

// ---------------------------------------------------------------------------------------------
// main

async function main() {
  // 1. reset generated content (keep the hand-written landing page)
  await ensureDir(CONTENT_OUT);
  for (const e of await readdir(CONTENT_OUT)) {
    if (KEEP.has(e)) continue;
    await rm(join(CONTENT_OUT, e), { recursive: true, force: true });
  }

  // 2. docs → content
  const files = await walkMd(DOCS_SRC);
  const pages = [];
  for (const rel of files) {
    const raw = redactHome(await readFile(join(DOCS_SRC, rel), "utf8"));
    const { title, description, body } = extractHeader(raw, rel);
    const rewritten = rewriteLinks(body, rel);
    const route = routeFor(rel);
    const outRel = rel === "README.md" ? "overview.md" : rel;
    const fm = {
      title,
      description,
      slug: isVerbatim(rel) ? rel.replace(/\.md$/, "") : undefined,
      editUrl: `${REPO_URL}/edit/main/docs/${rel}`,
      sidebar: rel === "README.md" ? { hidden: true } : { order: sidebarOrder(rel) },
    };
    await writeLF(join(CONTENT_OUT, outRel), `${frontmatter(fm)}\n${rewritten}\n`);
    pages.push({
      rel,
      route,
      title,
      description: description ?? "",
      body: rewritten,
      section: rel === "README.md" ? "" : rel.split("/")[0],
    });
  }

  // 2b. JSON Schemas → public/schemas/v3/ (served at their `$id`)
  await rm(SCHEMAS_OUT, { recursive: true, force: true });
  await ensureDir(SCHEMAS_OUT);
  for (const f of (await readdir(SCHEMAS_SRC)).filter((n) => n.endsWith(".schema.json")).sort()) {
    await copyFile(join(SCHEMAS_SRC, f), join(SCHEMAS_OUT, f));
  }

  // 3. ordering for llms.txt: section order, then explicit ORDER, then name
  pages.sort((a, b) => {
    const sa = SECTION_ORDER.indexOf(a.section);
    const sb = SECTION_ORDER.indexOf(b.section);
    if (sa !== sb) return sa - sb;
    const oa = sidebarOrder(a.rel);
    const ob = sidebarOrder(b.rel);
    if (oa !== ob) return oa - ob;
    return a.rel.localeCompare(b.rel, "en");
  });

  // 4. brand assets → public/brand (repo brand, overlaid by the site kit), logo, favicon, OG
  //    card and the app-icon set
  await ensureDir(join(PUBLIC_OUT, "brand"));
  await ensureDir(ASSETS_OUT);
  for (const f of (await readdir(BRAND_SRC)).sort()) {
    await copyFile(join(BRAND_SRC, f), join(PUBLIC_OUT, "brand", f));
  }
  // Overlay the site-owned brand kit (dark mark, small mark, corrected OG card): the brand
  // source of truth stays `assets/brand`, the site ships the improved artwork.
  if (existsSync(SITE_BRAND)) {
    for (const f of (await readdir(SITE_BRAND)).sort()) {
      await copyFile(join(SITE_BRAND, f), join(PUBLIC_OUT, "brand", f));
    }
  }
  const siteBrand = (name) => {
    const local = join(SITE_BRAND, name);
    return existsSync(local) ? local : join(BRAND_SRC, name);
  };
  await copyFile(join(BRAND_SRC, "axiom-mark.svg"), join(ASSETS_OUT, "logo.svg"));
  // The small mark survives at 16 px where the tick ring of the full mark does not.
  await copyFile(siteBrand("axiom-mark-small.svg"), join(PUBLIC_OUT, "favicon.svg"));
  await copyFile(siteBrand("og-image.svg"), join(PUBLIC_OUT, "og.svg"));
  await renderOg(siteBrand("og-image.svg"), join(PUBLIC_OUT, "og.png"));
  await emitAppIcons(siteBrand("axiom-mark-small.svg"));

  // 5. llms.txt / llms-full.txt
  const summary =
    "AXIOM is the transactional write gate for coding agents: an agent submits a Plan, AXIOM " +
    "compiles it to a canonical content-addressed Manifest, runs set-level checks over the whole " +
    "change set, and applies it with a hash-gated two-phase commit that leaves a journal and, " +
    "optionally, a signed attestation. One npm package (@codai/axiom-mcp) is an MCP server, a " +
    "CLI, a PreToolUse hook and a GitHub Action.";
  const llms = [
    "# AXIOM",
    "",
    `> ${summary}`,
    "",
    `Docs: ${SITE_URL}${BASE}/ · Source: ${REPO_URL}`,
    "",
    "## Docs",
    "",
  ];
  let lastSection = null;
  for (const p of pages) {
    if (p.section !== lastSection) {
      if (lastSection !== null) llms.push("");
      llms.push(`### ${SECTION_LABEL[p.section] ?? p.section}`, "");
      lastSection = p.section;
    }
    const url = `${SITE_URL}${BASE}${p.route}`;
    llms.push(`- [${p.title}](${url})${p.description ? `: ${p.description}` : ""}`);
  }
  llms.push("", "## Optional", "", `- [Full docs, one file](${SITE_URL}${BASE}/llms-full.txt)`, "");
  await writeLF(join(PUBLIC_OUT, "llms.txt"), llms.join("\n"));

  const full = [`# AXIOM — full documentation`, "", summary, "", "---", ""];
  for (const p of pages) {
    full.push(`# ${p.title}`, "", `URL: ${SITE_URL}${BASE}${p.route}`, "");
    if (p.description) full.push(`_${p.description}_`, "");
    full.push(plainBody(p.body), "", "---", "");
  }
  await writeLF(join(PUBLIC_OUT, "llms-full.txt"), full.join("\n"));

  // 6. install scripts — copied from templates/, normalised to LF, no BOM
  for (const name of ["install.sh", "install.ps1"]) {
    const src = await readFile(join(SITE_ROOT, "templates", name), "utf8");
    await writeLF(join(PUBLIC_OUT, name), src.replace(/^\uFEFF/, ""));
  }

  const digest = createHash("sha256");
  for (const p of pages) digest.update(p.rel).update(p.body);
  console.error(
    `[sync-docs] ${pages.length} pages → src/content/docs (content sha256 ${digest
      .digest("hex")
      .slice(0, 12)}); public/: brand, favicon.svg, og.{svg,png}, llms.txt, llms-full.txt, install.{sh,ps1}`,
  );
}

async function renderOg(svgPath, pngPath) {
  const { default: sharp } = await import("sharp");
  const svg = await readFile(svgPath);
  await ensureDir(dirname(pngPath));
  await sharp(svg, { density: 144 })
    .resize(1280, 640, { fit: "contain", background: "#fbf7ef" })
    .png({ compressionLevel: 9 })
    .toFile(pngPath);
}

/** Render the Apple touch icon + PWA icon set and the web manifest from the small mark. */
async function emitAppIcons(svgPath) {
  const { default: sharp } = await import("sharp");
  const svg = await readFile(svgPath);
  const sizes = [
    ["apple-touch-icon.png", 180],
    ["icon-192.png", 192],
    ["icon-512.png", 512],
  ];
  for (const [name, size] of sizes) {
    await sharp(svg, { density: 384 })
      .resize(size, size, { fit: "contain", background: "#fbf7ef" })
      .png({ compressionLevel: 9 })
      .toFile(join(PUBLIC_OUT, name));
  }
  const manifest = {
    name: "AXIOM",
    short_name: "AXIOM",
    description: "The transactional write gate for coding agents.",
    start_url: `${BASE}/`,
    scope: `${BASE}/`,
    display: "standalone",
    background_color: "#fbf7ef",
    theme_color: "#fbf7ef",
    icons: [
      { src: `${BASE}/icon-192.png`, sizes: "192x192", type: "image/png" },
      { src: `${BASE}/icon-512.png`, sizes: "512x512", type: "image/png" },
      { src: `${BASE}/icon-512.png`, sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
  await writeLF(join(PUBLIC_OUT, "site.webmanifest"), `${JSON.stringify(manifest, null, 2)}\n`);
}

main().catch((err) => {
  console.error(`[sync-docs] failed: ${err?.stack ?? err}`);
  process.exit(1);
});
