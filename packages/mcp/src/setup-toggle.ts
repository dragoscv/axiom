/**
 * `axiom setup off` / `on` / `remove` (S-1417): take the gate out of a repository and put it back,
 * without touching anything AXIOM did not write.
 *
 *   off    strip the AXIOM hook entries (and delete the hook files AXIOM owns outright). The gate
 *          stops running; the policy, the journal and the MCP entry stay.
 *   on     re-wire (`init --upgrade`), so the entries come back exactly as `setup init` writes them.
 *   remove `off` plus the AXIOM MCP server entry and the two policy files. The STATE directory
 *          (journal, CAS, undo logs) is never deleted here - deleting a decision journal silently
 *          would destroy the only record of what the gate did.
 */
import { readFile } from "node:fs/promises";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { ascii, type CliIo } from "./fleet.js";

export type ToggleAction = "off" | "on" | "remove";

export const SETUP_OFF_USAGE =
  "usage: axiom setup off [--root <dir>] [--dry-run] [--json]\n" +
  "  stop the gate running here: strip the AXIOM hook entries (and delete the hook files AXIOM owns)\n" +
  "  --root defaults to the current directory";
export const SETUP_ON_USAGE =
  "usage: axiom setup on [--root <dir>] [--dry-run] [--json]\n" +
  "  re-wire a repository that was turned off (idempotent, same as setup init --upgrade)\n" +
  "  --root defaults to the current directory";
export const SETUP_REMOVE_USAGE =
  "usage: axiom setup remove [--root <dir>] [--dry-run] [--json]\n" +
  "  take AXIOM out: hooks, the MCP entry and the policy files (the .axiom state directory stays)\n" +
  "  --root defaults to the current directory";

export function usageFor(action: ToggleAction): string {
  if (action === "on") return SETUP_ON_USAGE;
  if (action === "remove") return SETUP_REMOVE_USAGE;
  return SETUP_OFF_USAGE;
}

/** `setup init --upgrade` on this root: the inverse of `off`. */
async function rewire(root: string, dry: boolean, io: CliIo, json: boolean): Promise<number> {
  const { runInit } = await import("./ops-lazy.js");
  const r = await runInit({
    root,
    harness: "auto",
    upgrade: true,
    ...(dry ? { dryRun: true } : {}),
  });
  if (json) {
    io.stdout(JSON.stringify(r, null, 2));
    return 0;
  }
  io.stdout(ascii(`axiom setup on ${r.root} (harness: ${r.harnesses.join("+")})`));
  for (const f of r.files) {
    io.stdout(
      ascii(`  ${f.action.padEnd(8)} ${f.path}${f.reason === undefined ? "" : ` (${f.reason})`}`),
    );
  }
  for (const n of r.notes) io.stdout(ascii(`  note: ${n}`));
  if (r.diff !== undefined && r.diff !== "") io.stdout(r.diff);
  return 0;
}

export async function setupToggleMain(
  action: ToggleAction,
  argv: string[],
  io: CliIo,
): Promise<number> {
  let values: { root?: string; json?: boolean; "dry-run"?: boolean };
  try {
    values = parseArgs({
      args: argv,
      options: {
        root: { type: "string" },
        json: { type: "boolean" },
        "dry-run": { type: "boolean" },
      },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch (err) {
    io.stderr(`ERR_USAGE ${err instanceof Error ? err.message : String(err)}\n${usageFor(action)}`);
    return 2;
  }
  const root = path.resolve(values.root ?? process.cwd());
  const dry = values["dry-run"] === true;
  const json = values.json === true;

  if (action === "on") {
    // A repository that is not wired at all: say so instead of silently doing nothing.
    const hasPolicy =
      (await readFile(path.join(root, ".axiom", "axiom.json"), "utf8").then(
        () => true,
        () => false,
      )) ||
      (await readFile(path.join(root, ".github", "hooks", "axiom-gate.json"), "utf8").then(
        () => true,
        () => false,
      ));
    if (!hasPolicy) {
      io.stdout(
        ascii(`axiom setup on: ${root} was never wired - run 'axiom setup init --root ${root}'`),
      );
      return 1;
    }
    return rewire(root, dry, io, json);
  }

  const { unwire } = await import("./init.js");
  const r = await unwire(root, {
    ...(dry ? { dryRun: true } : {}),
    mcp: action === "remove",
    policy: action === "remove",
  });
  if (json) {
    io.stdout(
      JSON.stringify(
        {
          root,
          action,
          dryRun: dry,
          files: r.files,
          ...(r.diff === undefined ? {} : { diff: r.diff }),
        },
        null,
        2,
      ),
    );
    return 0;
  }
  io.stdout(ascii(`axiom setup ${action}${dry ? " --dry-run" : ""} - ${root}`));
  for (const f of r.files) {
    io.stdout(
      ascii(`  ${f.action.padEnd(8)} ${f.path}${f.reason === undefined ? "" : ` (${f.reason})`}`),
    );
  }
  if (r.diff !== undefined && r.diff !== "") io.stdout(r.diff);
  io.stdout(
    ascii(
      action === "remove"
        ? "the .axiom state directory (journal, CAS, undo logs) was NOT touched - delete it by hand to erase it"
        : "the policy and the .axiom state directory are untouched; 'axiom setup on' puts the hooks back",
    ),
  );
  return 0;
}
