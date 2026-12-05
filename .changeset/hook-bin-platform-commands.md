---
"@codai/axiom-mcp": patch
---

`setup doctor`'s `hook.bin` check judges only the gate commands this platform's harness would run
(S-1427). One wiring entry spells the same call three ways — `command`, `bash`, `powershell` — and
only the `powershell` line names the `axiom.cmd` cmd-shim, which `npm i -g` creates on Windows
only. Resolving it on Linux/macOS failed a correct global install (`hook.bin: fail`, `doctor` exit
2) while the command the harness actually runs resolved fine.

`axiom setup off` / `setup remove` now canonicalise `--root` before writing, like `setup init`
always did. Every write goes through the containment check, which compares real paths, so a root
reached through a symlink, a junction or a Windows 8.3 short name (`RUNNER~1`) had each legitimate
removal refused as `ERR_CONTAINMENT` — the failure every hosted Windows runner hit.
