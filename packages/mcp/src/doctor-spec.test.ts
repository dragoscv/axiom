/**
 * S-1409: the doctor reports when the tool catalogue a server SERVES drifts from the committed
 * `spec/tools.json`. The check is exercised directly (not through `runDoctor`) so the two tool
 * sets can be picked from a real `createServer` instance.
 */
import { describe, expect, it } from "vitest";
import { checkSpecTools } from "./doctor.js";
import { harness, tmpRepo } from "./test-helpers.js";
import { TOOL_DEFS, toolsFor } from "./tools.js";

const servedNames = async (
  root: string,
  serverOpts: Parameters<typeof harness>[1],
): Promise<string[]> => {
  const h = await harness([root], serverOpts);
  try {
    return (await h.client.listTools()).tools.map((t) => t.name);
  } finally {
    await h.close();
  }
};

describe("axiom doctor — spec/tools.json drift", () => {
  it("ok when the served set equals the committed spec", async () => {
    const repo = await tmpRepo("axiom-doctor-spec-");
    try {
      // The full registry is what the committed spec is GENERATED from.
      const served = await servedNames(repo.root, { tools: TOOL_DEFS });
      const c = await checkSpecTools(served);
      expect(c.id).toBe("spec.tools");
      expect(c.status).toBe("ok");
      expect(c.message).toContain(String(TOOL_DEFS.length));
    } finally {
      await repo.cleanup();
    }
  });

  it("warn (never fail) when the served set is smaller than the spec", async () => {
    const repo = await tmpRepo("axiom-doctor-spec-");
    try {
      // The default `core` toolset serves fewer tools than the committed spec lists.
      const served = await servedNames(repo.root, { tools: toolsFor("core") });
      expect(served.length).toBeLessThan(TOOL_DEFS.length);
      const c = await checkSpecTools(served);
      expect(c.id).toBe("spec.tools");
      expect(c.status).toBe("warn");
      expect(c.status).not.toBe("fail");
      // Detail carries both counts and names a tool present in the spec but not served.
      expect(c.message).toContain(String(served.length));
      expect(c.message).toContain(String(TOOL_DEFS.length));
      const specOnly = TOOL_DEFS.map((t) => t.name).filter((n) => !served.includes(n));
      expect(specOnly.some((n) => c.message.includes(n))).toBe(true);
    } finally {
      await repo.cleanup();
    }
  });
});
