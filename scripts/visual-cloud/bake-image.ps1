<#
.SYNOPSIS
  Bake image family `axiom-visual-runner` — the dedicated image the AXIOM visual
  runner boots from (S-1424). It carries Node, pnpm, Playwright chromium and
  code-server, so a run VM needs no apt/npm warm-up and can drive the VS Code
  extension capture (`--vsix`) as well as the site capture.

  Re-run when Node, pnpm, Playwright or code-server change a lot. A stale image
  still works — it is just a little slower — but the site capture installs
  Playwright/axe per run anyway (see vm-run.sh), so only code-server and the
  OS/browser deps are baked.

  Versions are read from the repo, never typed here:
    node        <- the major in .github/workflows/ci.yml (`node-version:`), resolved
                   to the newest patch on nodejs.org (-NodeVersion overrides)
    pnpm        <- package.json packageManager
    playwright  <- scripts/visual-cloud/run.mjs PW_VERSION
    code-server <- -CodeServerVersion (no repo pin yet; latest stable)

  Usage (from the repo root, on the workstation):
    pwsh -NoProfile -File scripts/visual-cloud/bake-image.ps1
    pwsh -NoProfile -File scripts/visual-cloud/bake-image.ps1 -Project brivio-488003 -CodeServerVersion 4.101.2

  NEVER deploys anything: it only creates a bake VM, snapshots it into the image
  family and deletes the VM. It needs GCP access (gcloud auth) — say so, do not
  pretend it can run without it.
#>
param(
  [string]$Project = 'brivio-488003',
  [string]$Zone = 'europe-central2-a',
  [string]$Family = 'axiom-visual-runner',
  [string]$CodeServerVersion = '4.146.0',
  [string]$Machine = 'n2d-standard-8',
  [string]$NodeVersion = ''
)
$ErrorActionPreference = 'Stop'
$root = Resolve-Path "$PSScriptRoot\..\.."
$tmp = Join-Path $root '.copilot-tmp\visual-cloud'
New-Item -ItemType Directory -Force $tmp | Out-Null

# The bake fetches Node from nodejs.org, so it needs an exact patch, while the
# repo pins only a major (`node-version: 24` in the workflows, `engines.node`).
# Read the major from the repo, then resolve it the way `actions/setup-node`
# would: the newest stable patch of that line. -NodeVersion skips the lookup.
function Resolve-NodeVersion {
  param([string]$Root)
  $major = ''
  $ci = Join-Path $Root '.github\workflows\ci.yml'
  if (Test-Path $ci) {
    $m = [regex]::Match((Get-Content $ci -Raw), '(?m)^\s*node-version:\s*(\d+)\s*$')
    if ($m.Success) { $major = $m.Groups[1].Value }
  }
  if (-not $major) {
    $engines = "$((Get-Content (Join-Path $Root 'package.json') -Raw | ConvertFrom-Json).engines.node)"
    $m = [regex]::Match($engines, '(\d+)')
    if ($m.Success) { $major = $m.Groups[1].Value }
  }
  if (-not $major) {
    throw 'node version discovery failed: no `node-version:` in .github/workflows/ci.yml and no engines.node'
  }
  $index = Invoke-RestMethod 'https://nodejs.org/dist/index.json' -TimeoutSec 60
  $pick = $index |
    Where-Object { $_.version -like "v$major.*" -and $_.version -notmatch '-' } |
    Select-Object -First 1
  if (-not $pick) { throw "node $major not found on nodejs.org/dist/index.json" }
  return $pick.version.TrimStart('v')
}

# Discover versions from the repo (never typed twice).
$pkg = Get-Content "$root\package.json" -Raw | ConvertFrom-Json
$pnpm = ($pkg.packageManager -split '@')[1]
$node = if ($NodeVersion) { $NodeVersion } else { Resolve-NodeVersion -Root $root }
$pw = [regex]::Match(
  (Get-Content "$root\scripts\visual-cloud\run.mjs" -Raw),
  'PW_VERSION\s*=\s*"([\d.]+)"').Groups[1].Value
if (-not ($pnpm -and $node -and $pw)) {
  throw "version discovery failed: pnpm=$pnpm node=$node playwright=$pw"
}
# The `--vsix` capture installs the packaged extension into the baked code-server, so its VS Code
# must satisfy `engines.vscode`. code-server 4.<minor> ships VS Code 1.<minor>; installing into an
# older one fails with "not compatible with VS Code 1.<minor>" AFTER a bake + a run VM are paid
# for, so the mismatch is refused here. Raise -CodeServerVersion (or lower engines.vscode) then.
$engines = (Get-Content "$root\packages\vscode-axm\package.json" -Raw | ConvertFrom-Json).engines.vscode
$engineMinor = [int]([regex]::Match("$engines", '\d+\.(\d+)').Groups[1].Value)
$codeMinor = [int]([regex]::Match($CodeServerVersion, '^\d+\.(\d+)').Groups[1].Value)
if ($engineMinor -and $codeMinor -lt $engineMinor) {
  throw "code-server $CodeServerVersion ships VS Code 1.$codeMinor, but packages/vscode-axm needs engines.vscode $engines - pass a newer -CodeServerVersion (see https://github.com/coder/code-server/releases)"
}
$stamp = Get-Date -Format 'yyyyMMdd-HHmm'
$vm = "axiom-visual-bake-$stamp"
$bucket = "brivio-e2e-runs-$Project"
$prefix = "gs://$bucket/axiom-visual/image"
Write-Host "node=$node pnpm=$pnpm playwright=$pw code-server=$CodeServerVersion -> $vm"

# LF-only startup script (files destined for Linux must be LF, no BOM).
$startup = Join-Path $tmp 'bake-image.sh'
[IO.File]::WriteAllText($startup, ((Get-Content "$PSScriptRoot\bake-image.sh" -Raw) -replace "`r`n", "`n"))

gcloud compute instances create $vm --project $Project --zone $Zone --machine-type $Machine `
  --image-family ubuntu-2404-lts-amd64 --image-project ubuntu-os-cloud `
  --boot-disk-size 100GB --boot-disk-type pd-balanced `
  --service-account "brivio-e2e-runner@$Project.iam.gserviceaccount.com" --scopes cloud-platform `
  '--labels=purpose=visual-bake,owner=axiom' --max-run-duration 1h --instance-termination-action STOP `
  "--metadata=run-prefix=$prefix,node-version=$node,pnpm-version=$pnpm,playwright-version=$pw,code-server-version=$CodeServerVersion" `
  "--metadata-from-file=startup-script=$startup"
if ($LASTEXITCODE) { throw 'bake VM create failed' }

Write-Host 'waiting for the bake VM to power itself off (~8-12 min)...'
$deadline = (Get-Date).AddMinutes(40)
do {
  Start-Sleep -Seconds 30
  $status = gcloud compute instances describe $vm --project $Project --zone $Zone --format 'value(status)'
  $tail = gcloud compute instances get-serial-port-output $vm --project $Project --zone $Zone 2>$null |
    Select-String 'BAKE_OK|startup-script.*(exit status|Error)' | Select-Object -Last 1
  Write-Host "  $status $tail"
  if ("$tail" -match 'exit status [1-9]') {
    Write-Warning "bake script failed - VM $vm left running for inspection (delete it by hand)"; exit 1
  }
} while ($status -ne 'TERMINATED' -and (Get-Date) -lt $deadline)

# The bake script leaves a marker in GCS; serial output is unreadable once TERMINATED.
gcloud storage ls "$prefix/bake.ok" --project $Project *> $null
if ($LASTEXITCODE -ne 0) {
  Write-Warning 'BAKE_OK not found - leaving the VM stopped for inspection, NOT creating an image.'
  exit 1
}
gcloud compute images create "$Family-$stamp" --project $Project --source-disk $vm --source-disk-zone $Zone `
  --family $Family --storage-location europe-central2 `
  "--labels=node=$($node -replace '\.','-'),pnpm=$($pnpm -replace '\.','-'),playwright=$($pw -replace '\.','-')"
if ($LASTEXITCODE) { throw 'image create failed' }
gcloud compute instances delete $vm --project $Project --zone $Zone --quiet --delete-disks all
# Keep the newest 3 images in the family.
gcloud compute images list --project $Project --filter "family=$Family" --sort-by '~creationTimestamp' --format 'value(name)' |
  Select-Object -Skip 3 | ForEach-Object { gcloud compute images delete $_ --project $Project --quiet }
Write-Host "OK image $Family-$stamp (family $Family) - the visual runner boots from it by default"
