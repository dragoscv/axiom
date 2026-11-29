// @ts-check
import { closeSync, ftruncateSync, openSync, readFileSync, writeSync } from "node:fs";
import { fileURLToPath } from "node:url";
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import mermaid from "astro-mermaid";
import starlightGitHubAlerts from "starlight-github-alerts";
import starlightLinksValidator from "starlight-links-validator";

const site = "https://dragoscv.github.io";
const base = "/axiom";
const repo = "https://github.com/dragoscv/axiom";

// `.axm` fences reuse the VS Code extension's TextMate grammar (single source). Shiki keys a
// language by `name`, so the display name "AXIOM plan" is replaced by the fence id. No
// `embeddedLangs: ["json"]`: Expressive Code loads bundled langs lazily and rejects the
// dependency ("Missing languages `json`"); an unresolved `source.json` include renders as text.
const axmGrammar = {
  ...JSON.parse(
    readFileSync(new URL("../../packages/vscode-axm/syntaxes/axm.tmLanguage.json", import.meta.url), "utf8"),
  ),
  name: "axm",
  displayName: "AXIOM plan",
};

/**
 * Starlight's injected 404 route always emits `<link rel="canonical">` (+ `og:url`) pointing at
 * `/axiom/404/`, which tells crawlers a not-found page is a real document. There is no config
 * switch for it, so the built page is rewritten: canonical/og:url dropped, `noindex` added.
 */
const noindex404 = {
  name: "axiom-404-noindex",
  hooks: {
    /** @param {{ dir: URL }} options */
    "astro:build:done": ({ dir }) => {
      const file = fileURLToPath(new URL("404.html", dir));
      // Read and rewrite through one descriptor (no exists-then-open race).
      let fd;
      try {
        fd = openSync(file, "r+");
      } catch (err) {
        if (/** @type {NodeJS.ErrnoException} */ (err).code === "ENOENT") return;
        throw err;
      }
      try {
        const html = readFileSync(fd, "utf8")
          .replace(/<link rel="canonical"[^>]*>/g, "")
          .replace(/<meta property="og:url"[^>]*>/g, "")
          .replace(/<head>/, '<head><meta name="robots" content="noindex">');
        ftruncateSync(fd, 0);
        writeSync(fd, html, 0, "utf8");
      } finally {
        closeSync(fd);
      }
    },
  },
};

export default defineConfig({
  site,
  base,
  trailingSlash: "always",
  integrations: [
    // astro-mermaid must run before Starlight so its code-fence transform is registered first.
    mermaid({ autoTheme: true }),
    starlight({
      title: "AXIOM",
      description: "The transactional write gate for coding agents.",
      logo: { src: "./src/assets/logo.svg", alt: "AXIOM" },
      favicon: "/favicon.svg",
      lastUpdated: true,
      social: [{ icon: "github", label: "GitHub", href: repo }],
      // Self-hosted fonts (@fontsource): no request to Google Fonts, so no visitor IP leaves the site.
      customCss: [
        "@fontsource/instrument-serif/400.css",
        "@fontsource/instrument-serif/400-italic.css",
        "@fontsource/inter/400.css",
        "@fontsource/inter/500.css",
        "@fontsource/inter/600.css",
        "@fontsource/jetbrains-mono/400.css",
        "@fontsource/jetbrains-mono/500.css",
        "./src/styles/custom.css",
      ],
      head: [
        { tag: "meta", attrs: { property: "og:type", content: "website" } },
        { tag: "meta", attrs: { property: "og:image", content: `${site}${base}/og.png` } },
        { tag: "meta", attrs: { property: "og:image:width", content: "1280" } },
        { tag: "meta", attrs: { property: "og:image:height", content: "640" } },
        {
          tag: "meta",
          attrs: {
            property: "og:image:alt",
            content: "AXIOM — the transactional write gate for coding agents",
          },
        },
        { tag: "meta", attrs: { name: "twitter:card", content: "summary_large_image" } },
        { tag: "meta", attrs: { name: "twitter:image", content: `${site}${base}/og.png` } },
        { tag: "link", attrs: { rel: "apple-touch-icon", href: `${site}${base}/apple-touch-icon.png` } },
        { tag: "link", attrs: { rel: "manifest", href: `${site}${base}/site.webmanifest` } },
        {
          // No-JS fallback: the theme switch and the search modal are JS-only, so hide them
          // rather than leave dead controls on every page when scripting is off. The mobile
          // menu still works (the Popover API needs no script) and every page is server-rendered.
          tag: "noscript",
          content: "<style>site-search,starlight-theme-select{display:none!important}</style>",
        },
        {
          // Wide tables and diagrams scroll horizontally: give each overflowing one keyboard
          // access (WCAG 1.4.10 reflow, 2.1.1; axe scrollable-region-focusable).
          // A single measurement at DOMContentLoaded is not enough: a table is only wider than
          // its column once the web font has replaced the fallback, so the pass runs again on
          // load, after `document.fonts.ready` and on resize. Idempotent, and it never removes
          // an attribute it added.
          //
          // Every run ENDS by marking the page ready (`<html data-ax-scroll-ready="1">`), so a
          // harness can wait for a SETTLED pass instead of sampling mid-flight — the CI axe pass
          // (scripts/site-a11y.mjs) saw 1 violation where the settled cloud capture saw 0
          // (docs/research/2026-11-29-rc4-visual-capture.md) purely by measuring before this pass
          // had run with the real font.
          tag: "script",
          content:
            "const tagScrollable=()=>{const tag=(el,label)=>{if(el.scrollWidth>el.clientWidth){el.tabIndex=0;if(!el.hasAttribute('aria-label'))el.setAttribute('aria-label',label+', scrollable')}};for(const t of document.querySelectorAll('.sl-markdown-content table'))tag(t,(t.querySelector('th')?.textContent?.trim()||'Table')+' (scrollable table)');for(const d of document.querySelectorAll('.ax-pipeline'))tag(d,'Pipeline diagram');for(const m of document.querySelectorAll('.mermaid'))tag(m,'Diagram');document.documentElement.dataset.axScrollReady='1'};addEventListener('DOMContentLoaded',tagScrollable);addEventListener('load',tagScrollable);if(document.fonts&&document.fonts.ready)document.fonts.ready.then(tagScrollable);let tagTimer;addEventListener('resize',()=>{clearTimeout(tagTimer);tagTimer=setTimeout(tagScrollable,150)});",
        },
        {
          tag: "meta",
          attrs: {
            name: "theme-color",
            content: "#fbf7ef",
            media: "(prefers-color-scheme: light)",
          },
        },
        {
          tag: "meta",
          attrs: {
            name: "theme-color",
            content: "#17181c",
            media: "(prefers-color-scheme: dark)",
          },
        },
      ],
      expressiveCode: {
        themes: ["github-light", "github-dark-default"],
        useStarlightDarkModeSwitch: true,
        shiki: { langs: [axmGrammar] },
      },
      sidebar: [
        {
          label: "Start here",
          items: [
            { label: "Overview", link: "/overview/" },
            { autogenerate: { directory: "getting-started" } },
          ],
        },
        { label: "Concepts", items: [{ autogenerate: { directory: "concepts" } }] },
        { label: "Guides", items: [{ autogenerate: { directory: "guides" } }] },
        { label: "Reference", items: [{ autogenerate: { directory: "reference" } }] },
        { label: "Integrations", items: [{ autogenerate: { directory: "integration" } }] },
        // docs/spec/** keeps its exact URIs (sync-docs sets `slug`): they are predicate types.
        { label: "Specifications", items: [{ autogenerate: { directory: "spec" } }] },
        // docs/research/** is not published (sync-docs EXCLUDE_DIRS) — it links to GitHub.
        { label: "Design", items: [{ autogenerate: { directory: "design" } }] },
        {
          label: "Legal",
          items: [
            { label: "Privacy", link: "/privacy/" },
            { label: "Licences", link: "/licences/" },
            { label: "License policy", link: "/legal/license-policy/" },
          ],
        },
      ],
      plugins: [
        starlightGitHubAlerts(),
        starlightLinksValidator({
          errorOnRelativeLinks: false,
          errorOnInvalidHashes: false,
        }),
      ],
    }),
    noindex404,
  ],
});
