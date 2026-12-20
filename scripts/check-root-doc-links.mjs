#!/usr/bin/env node
/**
 * check-root-doc-links — the docs SITE build validates the docs CONTENT
 * (`starlight-links-validator` in `apps/site`) but nothing ever validated the
 * repo-ROOT markdown. `CHANGELOG.md` linked a `docs/versioning.md` that does not
 * exist (the real file is `docs/reference/versioning.md`) and the green site
 * build never noticed, because that file is not part of the site.
 *
 * This guard checks both halves of a link:
 *   - a relative TARGET PATH exists on disk (resolved from the file's own dir);
 *   - a `#anchor` exists in the target file — computed as the GitHub heading slug
 *     (lowercase; drop everything but letters, digits, spaces, hyphens and
 *     underscores; spaces -> hyphens; duplicates get `-1`, `-2` ...) or accepted
 *     as an explicit `<a id="...">` / `name="..."`.
 *
 * `http(s)://`, `mailto:` and any other scheme are skipped; a bare `#anchor` is
 * checked against the file it lives in. Links inside fenced code blocks and
 * inline code spans are not links in a rendered document and are ignored.
 *
 * Output is the house shape (OK/FAIL, exit 0/1, `--json`). A self-test with
 * in-memory fixtures runs on every pass and proves the checker is non-vacuous:
 * it MUST flag a missing path and a bad anchor and MUST NOT flag a correct link,
 * a correct in-file anchor or an external URL.
 *
 * Usage: node scripts/check-root-doc-links.mjs [--self-test] [--json]
 */
import { join, posix } from "node:path";
import { args, exists, lineOf, REPO_ROOT, readText, report } from "./_guard-lib.mjs";

const NAME = "root-doc-links";

/** The repo-root markdown files whose links are otherwise unchecked. `PLAN.md` is the
 *  tracker (ids and decisions) and is deliberately out of scope. */
const ROOT_DOCS = [
  "README.md",
  "CHANGELOG.md",
  "MIGRATION.md",
  "SECURITY.md",
  "SUPPORT.md",
  "CONTRIBUTING.md",
  "CODE_OF_CONDUCT.md",
  "AGENTS.md",
];

/** A link with an explicit scheme (`http:`, `mailto:`, `tel:` ...) or a `//host`. */
const HAS_SCHEME = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

/** Inline markdown link or image: `[text](target)` / `![alt](<target> "title")`. */
const INLINE_LINK = /!?\[[^\]]*\]\(\s*(?:<([^>]*)>|([^()\s]+))(?:\s+["'][^"']*["'])?\s*\)/g;

/** Reference-style definition: `[label]: target` (footnote defs `[^x]:` skipped). */
const REF_DEF = /^[ \t]{0,3}\[([^\]]+)\]:[ \t]*<?([^\s>]+)>?/gm;

/** ATX heading. */
const HEADING = /^#{1,6}[ \t]+(.*?)[ \t]*#*[ \t]*$/gm;

/** An explicit HTML anchor in a target file. */
const HTML_ANCHOR = /<a\b[^>]*\b(?:id|name)\s*=\s*["']([^"']+)["']/gi;

/** Blank a line without moving any other character (keeps offsets and newlines). */
const blank = (line) => " ".repeat(line.length);

/** Mask the interior of fenced code blocks, preserving length and newlines. */
function maskFences(src) {
  let fenceChar = "";
  let fenceLen = 0;
  return src
    .split("\n")
    .map((line) => {
      const open = /^\s*(`{3,}|~{3,})/.exec(line);
      if (fenceChar) {
        if (open && open[1][0] === fenceChar && open[1].length >= fenceLen) fenceChar = "";
        return blank(line);
      }
      if (open) {
        fenceChar = open[1][0];
        fenceLen = open[1].length;
        return blank(line);
      }
      return line;
    })
    .join("\n");
}

/** Fences masked, then inline code spans masked (both are not links when rendered). */
function maskCode(src) {
  return maskFences(src).replace(/`[^`\n]*`/g, (m) => " ".repeat(m.length));
}

/** GitHub heading slug: lowercase, drop punctuation, spaces -> hyphens. */
function slugify(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

/** Every anchor a target file offers: heading slugs (with dedup suffixes) and HTML ids. */
function anchorsOf(src) {
  const text = maskFences(src);
  const anchors = new Set();
  const seen = new Map();
  HEADING.lastIndex = 0;
  for (let m = HEADING.exec(text); m !== null; m = HEADING.exec(text)) {
    const base = slugify(m[1]);
    if (!base) continue;
    const n = seen.get(base) ?? 0;
    if (n > 0) anchors.add(`${base}-${n}`);
    seen.set(base, n + 1);
    anchors.add(base);
  }
  HTML_ANCHOR.lastIndex = 0;
  for (let m = HTML_ANCHOR.exec(text); m !== null; m = HTML_ANCHOR.exec(text)) {
    anchors.add(m[1]);
    anchors.add(m[1].toLowerCase());
  }
  return anchors;
}

/** Does `raw` name an anchor of `anchors`? Tolerant of case and a duplicate suffix. */
function hasAnchor(anchors, raw) {
  let a = raw;
  try {
    a = decodeURIComponent(raw);
  } catch {
    a = raw;
  }
  const candidates = [a, a.toLowerCase()];
  const stripped = a.replace(/-\d+$/, "");
  if (stripped !== a) candidates.push(stripped, stripped.toLowerCase());
  return candidates.some((c) => anchors.has(c));
}

/**
 * Validate every link in one markdown file.
 * @param {string} file  repo-relative posix path of the file
 * @param {string} text  its content
 * @param {{exists:(p:string)=>boolean, read:(p:string)=>string|null}} fs
 * @returns {{problems: string[], links: number}}
 */
export function checkFile(file, text, fs) {
  const source = text.replace(/\r\n?/g, "\n");
  const dir = posix.dirname(file);
  const problems = [];
  let links = 0;

  const scan = (target, line) => {
    const raw = target.trim().replace(/^<|>$/g, "");
    if (!raw) return;
    links++;
    if (HAS_SCHEME.test(raw)) return;

    const hash = raw.indexOf("#");
    const pathPart = hash === -1 ? raw : raw.slice(0, hash);
    const anchor = hash === -1 ? "" : raw.slice(hash + 1);
    let decoded = pathPart;
    try {
      decoded = decodeURIComponent(pathPart);
    } catch {
      /* keep the raw path */
    }

    const target0 = decoded === "" ? file : posix.normalize(posix.join(dir, decoded));
    if (target0 !== file && target0.startsWith("..")) return; // outside the repo — not ours

    if (decoded !== "" && !fs.exists(target0)) {
      problems.push(`${file}:${line}: ${raw} -> target path does not exist`);
      return;
    }
    if (anchor === "") return;

    let anchorText = null;
    if (target0 === file) anchorText = source;
    else if (/\.mdx?$/i.test(target0)) anchorText = fs.read(target0);
    if (anchorText == null) return; // non-markdown target: no headings to compute

    if (!hasAnchor(anchorsOf(anchorText), anchor)) {
      problems.push(`${file}:${line}: ${raw} -> anchor "#${anchor}" not found in ${target0}`);
    }
  };

  const masked = maskCode(source);
  INLINE_LINK.lastIndex = 0;
  for (let m = INLINE_LINK.exec(masked); m !== null; m = INLINE_LINK.exec(masked)) {
    scan(m[1] ?? m[2] ?? "", lineOf(source, m.index));
  }
  REF_DEF.lastIndex = 0;
  for (let m = REF_DEF.exec(masked); m !== null; m = REF_DEF.exec(masked)) {
    if (m[1].startsWith("^")) continue; // footnote definition
    scan(m[2], lineOf(source, m.index));
  }
  return { problems, links };
}

/** In-memory fixtures: proves the checker both fires and does not over-fire. */
function selfTest() {
  const fixtures = new Map([
    [
      "README.md",
      [
        "# Title",
        "",
        "[good](./docs/a.md#a-heading)",
        "[missing](./docs/nope.md)",
        "[bad anchor](docs/a.md#not-there)",
        "[external](https://example.com/docs/versioning.md)",
        "[here](#title)",
        "[ref][r]",
        "",
        "[r]: ./docs/gone.md",
        "",
      ].join("\n"),
    ],
    ["docs/a.md", '# A Heading\n\n<a id="manual"></a>\n'],
  ]);
  const fs = {
    exists: (p) => fixtures.has(p),
    read: (p) => fixtures.get(p) ?? null,
  };
  const { problems } = checkFile("README.md", fixtures.get("README.md"), fs);
  const joined = problems.join("\n");
  const fails = [];
  const expect = (cond, msg) => {
    if (!cond) fails.push(msg);
  };
  expect(/nope\.md/.test(joined), "missing relative path was NOT caught");
  expect(/#not-there/.test(joined), "bad anchor was NOT caught");
  expect(/gone\.md/.test(joined), "missing reference-style target was NOT caught");
  expect(!/a\.md#a-heading/.test(joined), "a CORRECT link was flagged (false positive)");
  expect(!/example\.com/.test(joined), "an external link was flagged");
  expect(!/#title/.test(joined), "a correct in-file anchor was flagged");
  expect(problems.length === 3, `expected exactly 3 problems, got ${problems.length}`);
  return fails;
}

const selfFails = selfTest();
if (args.has("--self-test")) {
  report(
    NAME,
    selfFails.map((f) => `self-test: ${f}`),
    { notes: ["self-test"] },
  );
}

const realFs = {
  exists: (p) => exists(join(REPO_ROOT, ...p.split("/"))),
  read: (p) => {
    try {
      return readText(join(REPO_ROOT, ...p.split("/")));
    } catch {
      return null;
    }
  },
};

const problems = selfFails.map((f) => `self-test: ${f}`);
let filesChecked = 0;
let linksChecked = 0;
for (const file of ROOT_DOCS) {
  const abs = join(REPO_ROOT, file);
  if (!exists(abs)) continue;
  const res = checkFile(file, readText(abs), realFs);
  filesChecked++;
  linksChecked += res.links;
  problems.push(...res.problems);
}

report(NAME, problems, {
  notes: [
    `${filesChecked} files, ${linksChecked} links checked; self-test ${selfFails.length === 0 ? "passed" : "FAILED"}`,
  ],
  stats: { filesChecked, linksChecked },
});
