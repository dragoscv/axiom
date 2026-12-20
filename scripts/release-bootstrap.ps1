<#
.SYNOPSIS
  One-time first publish of the @codai/axiom-* v2 packages from a logged-in terminal.

.DESCRIPTION
  npm trusted publishing (OIDC) is configured PER PACKAGE on npmjs.com, so it cannot
  authorize a package that does not exist yet. Release run 35322058007 failed with 404 for
  exactly that reason. Run this ONCE, interactively, after `npm login` (2FA prompt will
  appear). Every later release goes through .github/workflows/release.yml.

  Publishes in dependency order so `workspace:*` (rewritten to exact versions by pnpm)
  always resolves. Idempotent: skips versions already on the registry.

  -Missing: repair mode. Publishes ONLY the packages whose current package.json version is
  absent from the registry (e.g. after a partial CI release such as v2.1.0, where trusted
  publishing was enabled for 2 of 9 packages). Same dependency order; no version bump.

  Visibility WAIT (S-1429): after each package is published it is polled on the registry
  until the exact version is visible before the NEXT package is published (`workspace:*`
  is rewritten to exact versions, so a dependent must resolve a packument that already
  lists its `@codai/axiom-*` deps). `-NoVisibilityWait` restores the old fire-and-forget
  order; `-VisibilityTimeoutSec` bounds the wait (default 300).

  -Deprecate (S-1429 / D-56): the owner-run `npm deprecate` pass for the versions that carry
  reproduced bypasses (2.x, 3.0.0), the `@codai/axiom-axm-lsp` shim and the hook bootstrap
  placeholders. Dry run without `-Publish`.

.EXAMPLE
  pwsh -NoProfile -File scripts/release-bootstrap.ps1            # dry run (default)
  pwsh -NoProfile -File scripts/release-bootstrap.ps1 -Publish   # real publish
  pwsh -NoProfile -File scripts/release-bootstrap.ps1 -Publish -Missing   # repair partial release
  pwsh -NoProfile -File scripts/release-bootstrap.ps1 -Deprecate          # dry run the 4.0.0 deprecations
  pwsh -NoProfile -File scripts/release-bootstrap.ps1 -Deprecate -Publish # apply them (after 4.0.0 is live)
#>
param(
  [switch]$Publish,
  [switch]$Missing,
  # S-1429: skip the per-package registry visibility poll (old fire-and-forget order).
  [switch]$NoVisibilityWait,
  # S-1429: how long to poll the registry for one package before failing the run.
  [int]$VisibilityTimeoutSec = 300,
  # S-1429 / D-56: run the prepared npm-deprecate pass instead of publishing.
  [switch]$Deprecate
)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

# Dependency order: every package after its @codai/axiom-* dependencies.
$order = @('schema', 'canon', 'plan', 'checks', 'apply', 'axm', 'axm-lsp', 'emitters-web', 'mcp')

$mode = if ($Deprecate) { 'DEPRECATE (-Deprecate)' } elseif ($Missing) { 'REPAIR (-Missing)' } else { 'BOOTSTRAP' }
if (-not $Publish) { Write-Host "$mode DRY RUN (pass -Publish to apply)." }
else { Write-Host "$mode publish" }
$who = npm whoami 2>$null
if (-not $who) { throw 'Not logged in to npm. Run "npm login" first.' }
Write-Host "npm user: $who"

# S-1429 / D-56: the prepared deprecations, applied AFTER 4.0.0 is live. npm deprecate needs an
# explicit package name per call (no wildcard package names), so the hook placeholders are
# expanded from the workspace. `npm deprecate` is reversible (re-run with an empty message).
if ($Deprecate) {
  Write-Host 'PREPARED DEPRECATIONS (D-56) - run only after 4.0.0 is live on npm.'
  $targets = [System.Collections.Generic.List[object]]::new()
  $targets.Add(@{ spec = '@codai/axiom-mcp@>=2.0.0 <3.0.0'; msg = 'superseded by 4.x: see MIGRATION.md' })
  $targets.Add(@{ spec = '@codai/axiom-mcp@3.0.0'; msg = 'carries reproduced gate bypasses; upgrade to 4.x: see MIGRATION.md' })
  $targets.Add(@{ spec = '@codai/axiom-axm-lsp@>=2.0.0 <4.0.0'; msg = 'the language server now ships inside @codai/axiom-axm (4.x); install @codai/axiom-axm@4 and use the axm LSP' })
  foreach ($hookName in (Get-ChildItem packages -Directory | Where-Object Name -like 'axiom-hook-*' | ForEach-Object { (Get-Content (Join-Path $_.FullName 'package.json') -Raw | ConvertFrom-Json).name })) {
    $targets.Add(@{ spec = "$hookName@0.0.0-bootstrap.0"; msg = 'bootstrap placeholder; use the version that matches @codai/axiom-mcp' })
  }
  $failed = 0
  foreach ($t in $targets) {
    if (-not $Publish) { Write-Host ('would deprecate {0} - "{1}"' -f $t.spec, $t.msg); continue }
    Write-Host ('deprecate {0}' -f $t.spec)
    npm deprecate $t.spec $t.msg
    if ($LASTEXITCODE -ne 0) { Write-Host ('   FAIL deprecate {0}' -f $t.spec); $failed++ }
  }
  if (-not $Publish) { Write-Host ''; Write-Host 'DRY RUN - pass -Publish to apply (npm login + 2FA required).'; exit 0 }
  if ($failed) { throw "$failed deprecation(s) failed" }
  Write-Host 'deprecations applied.'
  exit 0
}

pnpm build | Out-Null
node scripts/run-guards.mjs --quiet
if ($LASTEXITCODE -ne 0) { throw "guards failed; not publishing" }

$published = @()
foreach ($p in $order) {
  $dir = Join-Path 'packages' $p
  $pkg = Get-Content (Join-Path $dir 'package.json') -Raw | ConvertFrom-Json
  if ($pkg.private) { continue }
  $name = $pkg.name; $ver = $pkg.version
  if ($Missing) {
    # Repair mode only re-publishes a version that was already RELEASED (tagged); never
    # pushes an in-progress version from the working tree.
    $tag = git tag -l "v$ver"
    if (-not $tag) { throw "repair: tag v$ver does not exist for $name - not a released version" }
  }
  $live = npm view "$name@$ver" version 2>$null
  if ($live) { Write-Host "skip  $name@$ver (already published)"; continue }
  if ($Publish) {
    Write-Host "publish $name@$ver"
    pnpm --filter $name publish --access public --no-git-checks
    if ($LASTEXITCODE -ne 0) { throw "publish failed for $name" }
    # S-1429: visibility WAIT. npm's CDN lags `npm publish`; the next package's rewritten
    # `workspace:*` deps resolve a packument that must already list this version. Poll until
    # the exact version is visible before moving on (bounded by -VisibilityTimeoutSec).
    if (-not $NoVisibilityWait) {
      $deadline = (Get-Date).AddSeconds($VisibilityTimeoutSec)
      $visible = $false
      while ((Get-Date) -lt $deadline) {
        $seen = npm view "$name@$ver" version 2>$null
        if ($seen) { $visible = $true; break }
        Start-Sleep -Seconds 5
      }
      if (-not $visible) { throw "$name@$ver not visible on the registry after ${VisibilityTimeoutSec}s" }
      Write-Host "   visible: $name@$ver"
    }
    $published += "$name@$ver"
  } else {
    Write-Host "would publish $name@$ver"
  }
}

if ($Publish) {
  Write-Host ""
  Write-Host "published: $($published.Count) -> $($published -join ', ')"
  Write-Host "Next: on npmjs.com, for EACH package -> Settings -> Trusted publishing -> GitHub Actions:"
  Write-Host "  owner dragoscv, repo axiom, workflow release.yml, allow 'npm publish'."
  Write-Host "  CLI: npm trust github --file .github/workflows/release.yml --allow-publish (run inside each package dir)."
  Write-Host "Then future tags v* publish via CI with provenance."
}
