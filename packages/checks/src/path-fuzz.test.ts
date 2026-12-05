import { RelPathSchema } from "@codai/axiom-schema";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CASE_INSENSITIVE_FS } from "./facts/contained.js";
import { deriveManifestFacts } from "./facts/manifest.js";
import { pathAllow, pathDeny, pathReservedNames } from "./predicates/path.js";
import { makeBundle, profileWith } from "./test-helpers.test-helpers.js";
import type { FactContext } from "./types.js";

const segment = fc
  .stringMatching(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,11}$/)
  .filter((s) => !s.endsWith(".") && s !== "." && s !== "..");
const relPath = fc
  .array(segment, { minLength: 1, maxLength: 6 })
  .map((segs) => segs.join("/"))
  .filter((p) => RelPathSchema.safeParse(p).success);
const uniquePaths = fc.uniqueArray(relPath, { minLength: 1, maxLength: 20 });
const glob = fc.constantFrom(
  "**",
  "**/*.ts",
  "src/**",
  "*.md",
  "**/node_modules/**",
  "a/**/b",
  "{x,y}/**",
);

function ctxFor(paths: string[]): FactContext {
  const bundle = makeBundle(paths.map((p) => ({ path: p, content: "" })));
  return {
    manifest: bundle.manifest,
    bundle,
    facts: {
      manifest: deriveManifestFacts(bundle),
      content: async () => undefined,
      profile: profileWith([]).facts,
    },
  };
}

describe("path.* never crash on random RelPaths", () => {
  it("allow/deny/reservedNames return valid findings", async () => {
    await fc.assert(
      fc.asyncProperty(
        uniquePaths,
        fc.array(glob, { minLength: 1, maxLength: 3 }),
        async (paths, globs) => {
          const ctx = ctxFor(paths);
          const [a, d, r] = await Promise.all([
            pathAllow.run(ctx, { globs }),
            pathDeny.run(ctx, { globs }),
            pathReservedNames.run(ctx, {}),
          ]);
          // schema-valid paths never trip reservedNames
          expect(r).toEqual([]);
          // Every path is judged by at least one of the two predicates, every finding names
          // a real path, and each predicate reports a path at most once. `allow ∪ deny` is
          // NOT always an exact partition: where the filesystem is case-sensitive a path can
          // be reported by both (see the A1-14 note below).
          for (const p of paths) {
            expect(a.some((f) => f.path === p) || d.some((f) => f.path === p)).toBe(true);
          }
          for (const f of [...a, ...d]) expect(paths).toContain(f.path);
          expect(new Set(a.map((f) => f.path)).size).toBe(a.length);
          expect(new Set(d.map((f) => f.path)).size).toBe(d.length);
          // Where the filesystem is case-insensitive both predicates use the same case
          // policy, so one of them — and only one — flags every path.
          if (CASE_INSENSITIVE_FS) expect(a.length + d.length).toBe(paths.length);
        },
      ),
      { numRuns: 200 },
    );
  });
});

// Line comments, not a block comment: the glob literals below contain the two
// characters that would close one.
//
// `path.allow` and `path.deny` deliberately use different case policies, so the
// "allow ∪ deny partition the paths" assertion cannot hold on a case-sensitive
// filesystem. The CI counterexample that exposed it (ubuntu-24.04, fast-check seed
// 504198550, shrunk to paths `["X/_", "0"]` and globs `["{x,y}/**", "**/*.ts"]`) is
// exactly that case, and the two policies are what the code documents:
//
// - `path.deny` matches with `nocase: true` on EVERY platform (predicates/path.ts,
//   A1-14): a Linux process on a case-insensitive mount must still deny `.GIT/config`,
//   which is the same file as `.git/config` there. `PLAN.md` S-1405 and the A1-14 row
//   of the 2026-11-11 reality check record that decision for deny globs only.
// - `path.allow` keeps `globMatcher`'s documented default — `nocase` true only on
//   win32/darwin, whose default filesystems are case-insensitive (predicates/util.ts,
//   pinned by `predicates/util.test.ts`). Widening a PERMISSION case-insensitively
//   would be fail-OPEN, which the gate must never be: on a case-sensitive filesystem
//   `X/_` is a different file from `x/_` and must stay outside an allow list of
//   `{x,y}/**`. Deny may over-match (fail-closed); allow may not.
describe("path.allow / path.deny case policy (A1-14)", () => {
  const globs = ["{x,y}/**", "**/*.ts"];
  it("a case-differing path is denied everywhere and is only outside the allow list on a case-sensitive FS", async () => {
    const ctx = ctxFor(["X/_", "0"]);
    const [a, d] = await Promise.all([pathAllow.run(ctx, { globs }), pathDeny.run(ctx, { globs })]);
    // deny is case-insensitive on every platform: `X/_` matches `x/**`.
    expect(d.map((f) => f.path).sort()).toEqual(["X/_"]);
    // allow follows the filesystem default: `X/_` matches `x/**` only where case is ignored.
    expect(a.map((f) => f.path).sort()).toEqual(CASE_INSENSITIVE_FS ? ["0"] : ["0", "X/_"]);
  });
});
