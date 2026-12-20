/**
 * Regression locks for the `.axm` language server the extension ships (S-1423): the parser must
 * never throw on malformed input, and the tolerant scanner's plan-name rule must hold (a `{` after
 * `plan <name>` is the plan body, not a JSON block). These live here so the extension package fails
 * the build if a future `@codai/axiom-axm` breaks the contract it depends on.
 */
import { parseAxm } from "@codai/axiom-axm";
import { scan } from "@codai/axiom-axm/lsp";
import { describe, expect, it } from "vitest";

const GARBAGE = [
  "",
  "   ",
  "plan",
  "plan {",
  "{{{",
  "axiom",
  '"unterminated',
  "plan p { intent",
  "<<EOF",
  "plan p { artifact }",
  "\ufffd\ufffd",
  "plan p {".repeat(200),
];

/** Kind of the first token whose image starts with `image` (a json block token is the whole `{...}`). */
function kindOf(source: string, image: string): string | undefined {
  return scan(source).find((t) => t.image.startsWith(image))?.kind;
}

describe("parseAxm never throws", () => {
  it.each(GARBAGE)("returns diagnostics for %j instead of throwing", (source) => {
    let result: ReturnType<typeof parseAxm> | undefined;
    expect(() => {
      result = parseAxm(source);
    }).not.toThrow();
    expect(result).toBeDefined();
    expect(result?.diagnostics.length).toBeGreaterThan(0);
    expect(result?.diagnostics.some((d) => d.severity === "error")).toBe(true);
    // A document that did not parse cleanly carries no plan.
    if (result?.diagnostics.some((d) => d.severity === "error"))
      expect(result.plan).toBeUndefined();
  });
});

describe("scanner plan-name rule", () => {
  it("a `{` after `plan <name>` is a brace, never a JSON block", () => {
    expect(kindOf('plan meta {\n  intent "x"\n}', "{")).toBe("punct");
  });

  it("a `{` after `using <predicate>` is a JSON block", () => {
    expect(kindOf("check c using content.noSecrets {}", "{")).toBe("json");
  });
});
