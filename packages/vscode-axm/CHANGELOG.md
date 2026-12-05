# Changelog

All notable changes to the AXIOM VS Code extension (`axiom-axm`) are recorded here. The format is
based on [Keep a Changelog](https://keepachangelog.com/) and the extension follows the AXIOM
release version.

## Unreleased

### Added (S-1423)

- **AXIOM Decisions** view: a tree under the Explorer listing one row per judged write from
  `<root>/.axiom/decisions.jsonl` and the rotated months in `<root>/.axiom/decisions/<YYYY-MM>.jsonl`,
  each showing the deciding rule id or error code, the tool, and the time. Newest first; click a row
  to print the full record in the **AXIOM** output channel.
- **AXIOM: Undo a session** command: lists the undo sessions of the active folder
  (`axiom journal sessions --json`) and restores the chosen one through
  `axiom journal undo --session <id> --root <dir>`, with a Preview (dry run) option.
- **AXIOM: Doctor (quick)** command: runs `axiom setup doctor --root <dir>` and prints its human
  output to the channel.
- **AXIOM: Open decisions view** and **AXIOM: Refresh decisions** commands, plus a view-title
  refresh button.
- A **"Get started with AXIOM"** walkthrough (Init, Doctor, Decisions).
- Activation on `.axiom` / hook files (`workspaceContains:.axiom`, `.vscode/mcp.json`,
  `.github/hooks/axiom-gate.json`, `.claude/settings.json`) and on the decisions view.

### Changed (S-1423)

- **One status item per workspace folder** (multi-root): each shows that folder's gate state and is
  prefixed with the folder name when more than one folder is open.
- The status item now carries an **accessibility label** (`accessibilityInformation`) so a screen
  reader reads the gate level and the failing check ids.
- State is refreshed by a **file watcher** over the AXIOM state files, replacing the 10-minute
  polling timer; changes land immediately and no timer runs while the editor is idle.
- In a folder with **no `.axiom`**, the status bar is **neutral** ("AXIOM not set up") instead of a
  warning driven by the absence of hook files.

### Fixed (S-1423)

- **Format Document no longer deletes comments.** The bundled `.axm` formatter prints a canonical
  plan with no comment support; the extension now refuses its whole-document edit when the file
  carries a comment, leaving the file untouched instead of silently stripping them.

### Verified (S-1423)

- `parseAxm` never throws on malformed input (returns an error diagnostic), and the tolerant scanner
  keeps its plan-name rule (`plan <name> { ... }` is the plan body, not a JSON block). Regression
  tests lock both.
