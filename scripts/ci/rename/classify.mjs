// VENDORED from @codwen/standard src/rename/classify.mjs — do NOT edit here.
// Regenerate: node scripts/ci/rename/sync.mjs   (fails when it differs from the standard checkout)
// Classify ONE occurrence of a rename term into exactly one of four classes. This is the decision
// that makes a sweep correct, and the reason a blind `sed`/`-replace` is forbidden:
//
//   display    copy a person reads  -> the rewrite MAY change it
//   ident      an identifier, env, host, path, alias -> NEVER changed by the sweep (frozen)
//   record     evidence (ADRs, ledger, legal, trackers) -> NEVER changed (rewriting falsifies it)
//   generated  built from a source   -> NEVER hand-edited; regenerate instead
//
// The four are decided from the PATH (record/generated surface) and the LINE context (identifier
// shape, string literal). Everything is pure and exported, so the pre-commit guard and the tests
// reason about the same predicate the census uses.

const IDENT_CHAR = /[A-Za-z0-9_$@./\\-]/;

const PROSE_EXT = /\.(md|mdx|markdown|txt|html?|xml|svelte|vue|astro)$/i;
const I18N_DIR = /(^|\/)(messages|locales|i18n)\//i;

/**
 * A "prose" surface: a file where a bare word between moments of text is copy a person reads, not
 * code. On such a surface an unquoted occurrence can be display; on a code file it cannot (it would
 * be an identifier). Mirrors check-brand's `isDisplaySurface` without its full catalogue.
 */
export function isProseSurface(path) {
  return (
    PROSE_EXT.test(path) ||
    I18N_DIR.test(path) ||
    /\/store\//.test(path) ||
    /strings\.xml$/i.test(path)
  );
}

/**
 * Is `index` inside a quoted string literal on this line? A single-line scanner: it tracks `'`, `"`
 * and backtick, honours `\\` escapes, and stops at a `//` line comment. Heuristic by design (no
 * parser), and conservative: if unsure it says "not in a string" so the occurrence falls to `ident`.
 * @returns {string|null} the open quote char, or null when outside a literal.
 */
export function openQuoteAt(line, index, { backtick = true } = {}) {
  let quote = null;
  for (let i = 0; i < index && i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === quote) quote = null;
    } else if (c === "/" && line[i + 1] === "/") {
      return null; // a line comment starts before the match
    } else if (c === "'" || c === '"' || (backtick && c === "`")) {
      quote = c;
    }
  }
  return quote;
}

/** Literal spans of every keep pattern in the line (case-insensitive), as [start,end) pairs. */
export function keepSpans(line, keepPatterns) {
  const spans = [];
  const lc = line.toLowerCase();
  for (const pat of keepPatterns ?? []) {
    const p = String(pat).toLowerCase();
    if (!p) continue;
    let from = 0;
    for (;;) {
      const at = lc.indexOf(p, from);
      if (at === -1) break;
      spans.push([at, at + p.length]);
      from = at + 1;
    }
  }
  return spans;
}

/** True when [start,end) overlaps any [a,b) span. */
function overlaps(start, end, spans) {
  return spans.some(([a, b]) => start < b && end > a);
}

/**
 * Classify one matched occurrence.
 * @param {object} o
 * @param {string} o.line          the whole source line
 * @param {number} o.start         match start (0-based, in the line)
 * @param {number} o.end           match end (exclusive)
 * @param {'normal'|'record'|'generated'} o.pathClass  decided from the path by the caller
 * @param {string[]} [o.keepPatterns]
 * @returns {'display'|'ident'|'record'|'generated'}
 */
export function classifyOccurrence({
  line,
  start,
  end,
  pathClass = "normal",
  keepPatterns = [],
  bareWordIsCopy = false,
  inCode = false,
}) {
  if (pathClass === "record") return "record";
  if (pathClass === "generated") return "generated";

  const text = line.slice(start, end);
  const prev = start > 0 ? line[start - 1] : "";
  const next = end < line.length ? line[end] : "";

  // A whole-line CODE comment (`//`, `/*`, a `*` JSDoc continuation) is never display copy — it is
  // not shown to a user, and the codai codemod already skips comment lines. This was the single
  // biggest source of false "display" hits in a real repo (every JSDoc `* ... \`codai\` ...` line).
  // Scoped to code surfaces: on prose a leading `*`/`#` is a bullet or a heading, i.e. real copy.
  if ((!bareWordIsCopy || inCode) && /^\s*(?:\/\/|\/\*|\*)/.test(line)) return "ident";

  // An identifier shape: glued to an identifier char, or an all-caps run (an env/const name).
  if (prev && IDENT_CHAR.test(prev)) return "ident";
  if (next && IDENT_CHAR.test(next)) return "ident";
  if (/[A-Za-z]/.test(text) && text === text.toUpperCase()) return "ident";

  // A namespaced or path id: `codai:...` (a URI scheme, a `[codai:urgent]` marker), `...:codai`
  // (a URN `urn:codai:...`, an agentq resource `build:codai`, `codai::jam`), or `~codai` (a home
  // path). On every surface — a colon glued to the term is a namespace, never sentence punctuation
  // (which has a space). This is the family of frozen ids a plain word-boundary rule turns into
  // false "display" hits.
  if (prev === ":" || next === ":" || prev === "~") return "ident";

  // An interpolation placeholder: `{codai}` / `${codai}` is a runtime KEY substituted elsewhere
  // (e.g. 'operated by {codai}' -> the operator name), i.e. an identifier, never copy. Renaming it
  // silently breaks the interpolation (measured: apps/auth/src/ui/strings.ts -> the link-signup
  // test's 'DEZUX LTD' assertion failed).
  if (prev === "{" && next === "}") return "ident";

  // A path segment: the term between path separators (`.../codai/...`, `...\codai\...`) or glued to
  // a dot in a host (`codai.ro`) is a filesystem/host id. (IDENT_CHAR already covers a single
  // separator; this catches a term that is BOTH preceded and followed by one at a string edge.)
  if ((prev === "/" || prev === "\\" || prev === ".") && (next === "/" || next === "\\"))
    return "ident";

  // A term wrapped in BACKTICKS is inline code / a code span — an id (`model \`codai\``, the alias),
  // even when the whole line is itself inside a quoted string (a YAML/JSON `description: '... \`codai\` ...'`).
  if (prev === "`" && next === "`") return "ident";

  // An explicitly kept literal (x-codai-*, @codai/, codai.ro, CODAI_*, …).
  if (overlaps(start, end, keepSpans(line, keepPatterns))) return "ident";

  // Quotes: a `'…'`/`"…"` literal is display copy; a `` `…` `` span inside prose/yaml is inline CODE,
  // i.e. an id (`the \`codai\` alias`). Inside a fenced code block a backtick is not a quote at all.
  const quote = openQuoteAt(line, start, { backtick: !inCode });
  if (quote === "`") return "ident";
  if (quote) return "display";

  // A bare word: copy on a prose surface, an identifier in code (and inside a fenced code block).
  return bareWordIsCopy && !inCode ? "display" : "ident";
}

/**
 * The files a BLIND replace would corrupt: any file whose occurrences include ident/record/generated
 * hits on the same line as a display hit, or that hold ident/record hits at all while the term also
 * appears as display elsewhere. A sweep that ignores this is the sweep that broke ids three times.
 * @param {Array<{path:string,class:string}>} occurrences
 * @returns {Array<{path:string, reason:string}>}
 */
export function blindReplaceRisks(occurrences) {
  const byPath = new Map();
  for (const o of occurrences) {
    if (!byPath.has(o.path)) byPath.set(o.path, { display: 0, protected: 0 });
    const b = byPath.get(o.path);
    if (o.class === "display") b.display++;
    else b.protected++;
  }
  const out = [];
  for (const [path, b] of byPath) {
    if (b.display > 0 && b.protected > 0) {
      out.push({
        path,
        reason: `${b.display} display + ${b.protected} protected (ident/record/generated) on the same file — a whole-file replace would corrupt the protected ones`,
      });
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}
