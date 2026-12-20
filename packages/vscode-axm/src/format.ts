/**
 * Comment guard for the `.axm` Format Document action (S-1423).
 *
 * The bundled `.axm` formatter (`formatAxm`) prints a canonical plan and has no comment support,
 * so applying its whole-document edit to a file that carries comments would delete them silently.
 * The extension wraps the language client's formatting provider with `keepFormatEdits`: when the
 * document has a comment the edit is dropped and the file is left exactly as the author wrote it.
 *
 * `hasComments` is a small, self-contained scan (strings and heredoc bodies are opaque) so the
 * guard costs nothing at load time and cannot itself throw on a half-written document.
 */

/** Index just past the string literal opened at `start` (a `"`), or past the newline / end. */
function skipString(source: string, start: number): number {
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === '"') return i + 1;
    if (ch === "\n") return i;
    i++;
  }
  return source.length;
}

/**
 * Index just past the heredoc opened at `start` (`<<TERM`), or -1 when `start` does not open one.
 * The body is opaque, so `//` inside content is not mistaken for a comment.
 */
function skipHeredoc(source: string, start: number): number {
  const m = /^<<([A-Za-z_][A-Za-z0-9_-]*)[ \t]*\r?\n/.exec(source.slice(start, start + 256));
  if (m === null) return -1;
  const term = m[1] ?? "";
  let lineStart = start + m[0].length;
  for (;;) {
    let eol = source.indexOf("\n", lineStart);
    if (eol < 0) eol = source.length;
    let line = source.slice(lineStart, eol);
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (line === term) return eol;
    if (eol >= source.length) return source.length;
    lineStart = eol + 1;
  }
}

/** True when `source` contains a slash-slash line comment or a slash-star block comment. */
export function hasComments(source: string): boolean {
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "/" && (source[i + 1] === "/" || source[i + 1] === "*")) return true;
    if (ch === '"') {
      i = skipString(source, i);
      continue;
    }
    if (ch === "<" && source[i + 1] === "<") {
      const end = skipHeredoc(source, i);
      if (end !== -1) {
        i = end;
        continue;
      }
    }
    i++;
  }
  return false;
}

/**
 * Drop a whole-document reformat when the source has comments. `T` is the provider's edit type
 * (a `vscode.TextEdit[]` at runtime), so this stays pure and unit-testable without the host.
 */
export function keepFormatEdits<T>(source: string, edits: readonly T[]): T[] {
  return hasComments(source) ? [] : [...edits];
}
