/**
 * Extension-host smoke test: `activate()` is run against the in-process `vscode` stub (aliased in
 * `vitest.config.ts`) and the contributed ids in `package.json` are checked to all resolve, so a
 * view / menu / walkthrough can never point at a command this extension does not register.
 */
import { readFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import * as vscode from "vscode";
import { NOT_SET_UP_LABEL } from "./decisions.js";
import { activate, deactivate } from "./extension.js";

interface TestStub {
  reset(): void;
  state: { folders: unknown[]; trusted: boolean };
  commands: Map<string, unknown>;
  treeViews: Array<{
    id: string;
    options: { treeDataProvider: { getChildren(e?: unknown): Promise<Array<{ label?: string }>> } };
  }>;
  statusItems: Array<{ accessibilityInformation?: { label: string } }>;
  watchers: string[];
  folder(fsPath: string, name?: string): unknown;
}
const stub = (vscode as unknown as { __axiomTest: TestStub }).__axiomTest;

interface Manifest {
  activationEvents: string[];
  contributes: {
    commands: Array<{ command: string }>;
    views: Record<string, Array<{ id: string }>>;
    menus: Record<string, Array<{ command: string }>>;
    walkthroughs: Array<{ steps: Array<{ completionEvents?: string[] }> }>;
  };
}
const manifest = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8"),
) as Manifest;

/** Only `subscriptions` is used by `activate`; the rest of the host context is stubbed away. */
const context = {
  subscriptions: [] as unknown[],
} as unknown as Parameters<typeof activate>[0];

function referencedCommands(): string[] {
  const ids: string[] = [];
  for (const group of Object.values(manifest.contributes.menus)) {
    for (const m of group) ids.push(m.command);
  }
  for (const w of manifest.contributes.walkthroughs) {
    for (const step of w.steps) {
      for (const e of step.completionEvents ?? []) {
        if (e.startsWith("onCommand:")) ids.push(e.slice("onCommand:".length));
      }
    }
  }
  return ids;
}

beforeEach(async () => {
  stub.reset();
  const root = await mkdtemp(join(tmpdir(), "axm-ext-"));
  stub.state.trusted = true;
  stub.state.folders = [stub.folder(root, "demo")];
  context.subscriptions.length = 0;
});

describe("extension activation", () => {
  it("registers every contributed command and view (no dangling ids)", () => {
    activate(context);
    for (const c of manifest.contributes.commands) {
      expect(stub.commands.has(c.command), c.command).toBe(true);
    }
    const viewIds = Object.values(manifest.contributes.views)
      .flat()
      .map((v) => v.id);
    expect(viewIds).toContain("axiom.decisions");
    for (const id of viewIds) {
      expect(
        stub.treeViews.some((v) => v.id === id),
        id,
      ).toBe(true);
    }
  });

  it("every command referenced by a menu or walkthrough is contributed", () => {
    const contributed = new Set(manifest.contributes.commands.map((c) => c.command));
    for (const id of referencedCommands()) expect(contributed.has(id), id).toBe(true);
  });

  it("activates on .axiom / hook files and uses a file watcher, not a timer", () => {
    expect(manifest.activationEvents).toContain("workspaceContains:.axiom");
    expect(
      manifest.activationEvents.some((e) => e.includes("mcp.json") || e.includes("hooks")),
    ).toBe(true);
    activate(context);
    expect(stub.watchers).toContain("**/.axiom/decisions.jsonl");
  });

  it("the status item carries an accessibility label (one per folder)", async () => {
    activate(context);
    await vscode.commands.executeCommand("axiom.refresh");
    const labeled = stub.statusItems.filter((s) => s.accessibilityInformation !== undefined);
    expect(labeled.length).toBeGreaterThan(0);
    expect(labeled[0]?.accessibilityInformation?.label).toContain("AXIOM gate:");
  });

  it("keeps one labelled status item per workspace folder (multi-root)", async () => {
    const one = await mkdtemp(join(tmpdir(), "axm-ext1-"));
    const two = await mkdtemp(join(tmpdir(), "axm-ext2-"));
    stub.state.folders = [stub.folder(one, "one"), stub.folder(two, "two")];
    activate(context);
    await vscode.commands.executeCommand("axiom.refresh");
    const labels = stub.statusItems
      .map((s) => s.accessibilityInformation?.label ?? "")
      .filter((l) => l.includes("AXIOM gate:"));
    expect(labels).toHaveLength(2);
    expect(labels.join(" ")).toContain("one: AXIOM gate:");
    expect(labels.join(" ")).toContain("two: AXIOM gate:");
  });

  it("shows a neutral not-set-up node when the folder has no .axiom", async () => {
    activate(context);
    const view = stub.treeViews.find((v) => v.id === "axiom.decisions");
    expect(view).toBeDefined();
    if (view === undefined) return;
    const children = await view.options.treeDataProvider.getChildren();
    expect(children).toHaveLength(1);
    expect(children[0]?.label).toBe(NOT_SET_UP_LABEL);
  });

  it("deactivate is safe before and after a stop", () => {
    activate(context);
    expect(() => deactivate()).not.toThrow();
  });
});
