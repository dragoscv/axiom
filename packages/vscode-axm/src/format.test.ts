import { describe, expect, it } from "vitest";
import { hasComments, keepFormatEdits } from "./format.js";

describe("hasComments", () => {
  it("detects line and block comments", () => {
    expect(hasComments("plan p {\n  // a note\n}\n")).toBe(true);
    expect(hasComments("/* header */\nplan p {}\n")).toBe(true);
  });

  it("does not mistake a comment sequence inside a string", () => {
    expect(hasComments('intent "see https://example.com/x"\n')).toBe(false);
    expect(hasComments('intent "a /* not a comment */ b"\n')).toBe(false);
  });

  it("does not mistake a comment sequence inside a heredoc body", () => {
    const src = [
      'artifact "a.txt" {',
      "  op create",
      "  inline <<EOF",
      "// keep me",
      "EOF",
      "}",
    ].join("\n");
    expect(hasComments(src)).toBe(false);
  });

  it("a plain comment-free plan has no comments", () => {
    expect(hasComments('axiom "2"\nplan p {\n  intent "x"\n}\n')).toBe(false);
    expect(hasComments("")).toBe(false);
  });
});

describe("keepFormatEdits", () => {
  it("drops a whole-document edit when the source has comments", () => {
    const edits = [{ newText: "reformatted" }];
    expect(keepFormatEdits("// note\nplan p {}", edits)).toEqual([]);
  });

  it("keeps the edits when the source has no comments, as a fresh array", () => {
    const edits = [{ newText: "reformatted" }];
    const kept = keepFormatEdits("plan p {}", edits);
    expect(kept).toEqual(edits);
    expect(kept).not.toBe(edits);
  });
});
