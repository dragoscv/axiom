/**
 * The decision journal promises (D-45 / S-1316) that a line is redacted before it is written:
 * `command`, `reason` and `override_reason` pass through the `content.noSecrets` SECRET patterns
 * and every match becomes `[REDACTED:<pattern>]`. `decisions.test.ts` checks `redactText` in
 * isolation; this file drives the SAME write path the gate uses — `appendDecision`, the function
 * `gate.ts` `recorded()` calls — with a hostile shell command and then reads
 * `.axiom/decisions.jsonl` back OFF DISK, so a regression that leaked a live token is caught as a
 * file on disk, not as a string comparison somewhere in the pipeline.
 *
 * Every secret-looking value is assembled from pieces at runtime, so no key-shaped literal lives in
 * this source. The values are ASCII, which means a leak would also appear verbatim in the raw JSON
 * line — the assertions below check both the parsed record and the raw bytes.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendDecision, DECISIONS_FILE, type DecisionRecord, readDecisions } from "./decisions.js";
import { type TmpRepo, tmpRepo } from "./test-helpers.js";

/** Joins pieces so that no single string literal here is key-shaped. */
const piece = (...parts: string[]): string => parts.join("");

/** `gh[pousr]_` + 40 chars → matches the `githubToken` secret pattern. */
const GITHUB_TOKEN = piece("gh", "p_", "A".repeat(40));
/** `eyJ….….…` triple-dot → matches the `jwt` secret pattern. */
const JWT = piece("ey", "J", "h".repeat(6), ".", "p".repeat(8), ".", "s".repeat(8));
/** A plain value with no secret shape of its own: only `credentialAssignment` can catch it. */
const INLINE_SECRET = piece("s3cr3t", "-", "V4lue", "-", "9");

/** The marker the code actually writes (`redactText` → `[REDACTED:${name}]`). */
const REDACTED = (name: string): string => `[REDACTED:${name}]`;

let root: TmpRepo;
let home: TmpRepo;

beforeEach(async () => {
  root = await tmpRepo("axiom-redaction-");
  home = await tmpRepo("axiom-redaction-home-");
});
afterEach(async () => {
  await root.cleanup();
  await home.cleanup();
});

const rec = (over: Partial<DecisionRecord> = {}): DecisionRecord => ({
  v: 1,
  decided_at: "2026-11-29T10:00:00.000Z",
  agent_id: "vscode:redaction-session",
  principal: { subject: "redaction-tester" },
  tool: "run_in_terminal",
  args_hash: "sha256:00",
  args_state: "recorded",
  decision: "deny",
  paths: ["src/app.ts"],
  profile: ".axiom/axiom.json",
  ...over,
});

describe("decision journal redaction (S-1316) — hostile command through appendDecision", () => {
  it("redacts a token, a --token= value, an inline assignment and a home path before writing", async () => {
    // An absolute path under the temp HOME, written as the value of a credential assignment so the
    // `credentialAssignment` pattern removes the whole `NAME="…"` window, path included.
    const homePath = join(home.root, "secrets", "deploy.key");
    const command = [
      "deploy",
      `--token=${JWT}`,
      `PASSWORD="${INLINE_SECRET}"`,
      `CONFIG_SECRET="${homePath}"`,
      `&& curl -H "Authorization: token ${GITHUB_TOKEN}" https://api.example.com`,
    ].join(" ");

    await appendDecision(
      root.root,
      rec({
        command,
        reason: `blocked: payload carried ${GITHUB_TOKEN}`,
        override_reason: `allowed once, saw ${JWT}`,
        relaxed: "override",
      }),
    );

    // Read the journal back off disk, exactly as an attacker or an auditor would.
    const raw = await readFile(join(root.root, DECISIONS_FILE), "utf8");
    const [written] = await readDecisions(root.root);
    const writtenCommand = written?.command ?? "";

    // 1 + 2 + 3. No secret value is written verbatim — neither in the parsed record nor the raw line.
    expect(writtenCommand).not.toContain(GITHUB_TOKEN);
    expect(raw).not.toContain(GITHUB_TOKEN);
    expect(writtenCommand).not.toContain(JWT);
    expect(raw).not.toContain(JWT);
    expect(writtenCommand).not.toContain(INLINE_SECRET);
    expect(raw).not.toContain(INLINE_SECRET);
    expect(written?.reason).not.toContain(GITHUB_TOKEN);
    expect(written?.override_reason).not.toContain(JWT);

    // 4. The absolute home path is gone (a raw line would carry it JSON-escaped).
    expect(writtenCommand).not.toContain(homePath);
    expect(raw).not.toContain(JSON.stringify(homePath).slice(1, -1));

    // 5. The real marker is present where a value was removed.
    expect(writtenCommand).toContain(REDACTED("githubToken"));
    expect(writtenCommand).toContain(REDACTED("jwt"));
    expect(writtenCommand).toContain(REDACTED("credentialAssignment"));
    expect(written?.reason).toContain(REDACTED("githubToken"));
    expect(written?.override_reason).toContain(REDACTED("jwt"));

    // The redactor is selective, not a blanket wipe: the harmless parts survive.
    expect(writtenCommand).toContain("deploy");
    expect(writtenCommand).toContain("curl -H");
    expect(writtenCommand).toContain("https://api.example.com");
  });

  it("leaves an ordinary command untouched (positive control)", async () => {
    await appendDecision(root.root, rec({ tool: "Bash", command: "git status" }));

    const raw = await readFile(join(root.root, DECISIONS_FILE), "utf8");
    const [written] = await readDecisions(root.root);

    expect(written?.command).toBe("git status");
    expect(raw).toContain("git status");
    expect(raw).not.toContain("[REDACTED:");
  });
});
