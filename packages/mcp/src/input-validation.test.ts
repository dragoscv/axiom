import { describe, expect, it } from "vitest";
import { harness, makePlan, structured, textOf, tmpRepo } from "./test-helpers.js";

/**
 * MC-19 (S-1421): an argument the declared input schema rejects used to come back as the SDK's
 * plain-text result — `{ isError: true, content: [{ type: "text", text: "Input validation
 * error: …" }] }` with no `structuredContent` and no `code` — so AXIOM's "every failure is one
 * JSON line carrying a closed-enum code" contract did not hold for the one failure mode a
 * mis-calling agent is most likely to hit. `wrapHandler` now judges the input itself.
 */
describe("MC-19: a rejected argument is a coded tool error", () => {
  it("answers ERR_INVALID_INPUT on the text half and the structured half", async () => {
    const repo = await tmpRepo();
    const h = await harness([repo.root]);
    try {
      // `axiom_plan_compile` needs `plan`; send nothing.
      const r = await h.call("axiom_plan_compile", {});
      expect(r.isError).toBe(true);
      const s = structured<{ code: string; message: string; details?: { tool?: string } }>(r);
      expect(s.code).toBe("ERR_INVALID_INPUT");
      expect(s.message).toContain("axiom_plan_compile");
      expect(s.details?.tool).toBe("axiom_plan_compile");
      // A client that ignores `structuredContent` still reads the same one-line JSON.
      expect((JSON.parse(textOf(r)) as { code: string }).code).toBe("ERR_INVALID_INPUT");
    } finally {
      await h.close();
      await repo.cleanup();
    }
  });

  it("still advertises the real input schema, and a well-formed call is unaffected", async () => {
    const repo = await tmpRepo();
    const h = await harness([repo.root]);
    try {
      // The point of the fix: the SDK validates permissively, but `tools/list` must still show
      // the true schema, or an agent loses the argument documentation it calls the tool from.
      const listed = await h.client.listTools();
      const tool = listed.tools.find((t) => t.name === "axiom_plan_compile");
      expect(tool, "axiom_plan_compile must be listed").toBeDefined();
      const required = (tool?.inputSchema as { required?: string[] } | undefined)?.required;
      expect(required).toContain("plan");

      const ok = await h.call("axiom_plan_validate", { plan: makePlan({ "a.txt": "a\n" }) });
      expect(ok.isError ?? false).toBe(false);
      expect(structured<{ ok?: boolean }>(ok).ok).toBe(true);
    } finally {
      await h.close();
      await repo.cleanup();
    }
  });
});
