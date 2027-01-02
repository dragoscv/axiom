---
"@codwen/axiom-mcp": patch
---

`house.forcePush` no longer fires on a lone `+` next to an ordinary push. In PowerShell the `+`
of an expression wrapped around the call, as in `'pushed: ' + (git push origin main) + ' ok'`,
was read as a forced refspec and the push was denied. A forced refspec is a `+` followed by a
ref (`+main`, `+HEAD:refs/heads/main`); those are still denied, inside such an expression too.