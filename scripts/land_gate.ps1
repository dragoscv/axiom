<#
AXIOM land gate - the command `agentq land` runs before it merges this repository.

It is the fast part of `.githooks/pre-push` plus the Biome check CI enforces (the
`Lint (Biome)` step), as one command agentq can call. The heavy CI-only work - build,
typecheck, the full vitest suite - stays in CI; and a docs-only change runs none of
that there, which is exactly why a lint error could reach CI and turn the job red.

Declared in `bin/agentq-config.json` as landGate.axiom. Exit non-zero to block the land.
#>
$ErrorActionPreference = 'Continue'
Set-Location (git rev-parse --show-toplevel)

Write-Host 'land_gate: pnpm exec biome check .'
& pnpm exec biome check .
if ($LASTEXITCODE -ne 0) {
  [Console]::Error.WriteLine('land_gate: biome check failed')
  exit 1
}

Write-Host 'land_gate: node scripts/run-guards.mjs --fast'
& node scripts/run-guards.mjs --fast
if ($LASTEXITCODE -ne 0) {
  [Console]::Error.WriteLine('land_gate: fast guards failed')
  exit 1
}

Write-Host 'land_gate: OK'
exit 0
