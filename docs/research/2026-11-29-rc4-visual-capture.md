# AXIOM 4.0.0 — cloud visual + axe capture (S-1424, S-1425)

Dated record of the first live capture of the docs site and the VS Code extension from the
dedicated cloud image. Browser tests never run on the workstation (owner rule), so this is the
only evidence for the site's accessibility claims and for the extension's user-visible surfaces.

Two runs were needed: the first exported two real defects, both fixed, and the second is clean.

## Environment

| | |
|---|---|
| Image family | `axiom-visual-runner` (project `brivio-488003`, bucket `brivio-e2e-runs-brivio-488003`) |
| Image, run 1 | `axiom-visual-runner-20261129-1509` — node 24.22.3, pnpm 12.3.4, Playwright 1.64.1, code-server 4.101.2 |
| Image, run 2 | `axiom-visual-runner-20261129-1605` — same, but code-server **4.146.0** |
| VM | `e2-standard-4` spot, `europe-central2-a`, deleted by the runner and again by the VM's own trap |
| Cost | run 1 ~$0.004, run 2 ~$0.003 (list price; both VMs verified deleted) |
| Runner | `scripts/visual-cloud/run.mjs` (bake: `scripts/visual-cloud/bake-image.ps1`) |

## Commands

```powershell
# one-off bake (versions discovered from the repo, never typed twice)
pwsh -NoProfile -File scripts/visual-cloud/bake-image.ps1

# build the site from the branch, pack the extension, then capture both
pnpm --filter @codai/axiom-site build
pnpm --filter axiom-axm run package
node scripts/visual-cloud/run.mjs --out .copilot-tmp/visual/rc4-local `
  --site-dist apps/site/dist --vsix .copilot-tmp/axiom-axm-4.0.0.vsix
```

Both runs used `--site-dist` (the local build of the branch, served on the VM under `/axiom/`)
and `--vsix` (the packaged `axiom-axm-4.0.0.vsix` installed into the baked code-server).

## Run 1 (`20261129-134937-atat`) — two defects

**Site:** 114 screenshots, 30 axe runs (`wcag2a`, `wcag2aa`, `wcag21aa`, `wcag22aa` @ 1440x900),
no capture errors, every page 200 and the deliberate 404 path 404, mermaid rendered.
**Axe: 2 serious findings — `scrollable-region-focusable`, 3 nodes on 2 pages, dark theme only:**
`/concepts/pipeline/` (`table:nth-child(4)`) and `/reference/error-codes/` (`table:nth-child(11)`,
`table:nth-child(15)`). The site's tables are horizontally scrollable, and the pass that was
supposed to give an overflowing container keyboard access measured `scrollWidth` once at
`DOMContentLoaded` — before the web font replaced the fallback, so a table that only overflows
after the font loads was never tagged.

**Extension:** 5/6 surfaces. `status-bar` was never reached, and install failed with
`Unable to install extension 'dragoscv.axiom-axm' as it is not compatible with VS Code '1.101.2'`
— `packages/vscode-axm` declares `engines.vscode ^1.138.0`, while the baked code-server 4.101.2
ships VS Code 1.101.2.

## Fixes

| Defect | Fix |
|---|---|
| tables never tagged in dark | `apps/site/astro.config.mjs`: the tagging pass now runs on `DOMContentLoaded`, on `load`, after `document.fonts.ready` and (debounced) on resize; the extracted script is syntax-checked with `node --check` |
| code-server too old for the extension | `scripts/visual-cloud/bake-image.ps1` defaults to code-server `4.146.0` and **refuses a version whose VS Code minor is below `engines.vscode`** before paying for a bake VM (probe: `4.101.2` is rejected with the reason) |
| the first bake never resolved a Node version | `bake-image.ps1` read `.github/actions/setup-workspace/action.yml`, which does not exist in this repository; it now reads the major from `node-version:` in `.github/workflows/ci.yml` and resolves that line to the newest patch on `nodejs.org` |
| explicit `PLAYWRIGHT_BROWSERS_PATH` pointed away | `vm-run.sh` exported `/opt/axiom-visual/browsers`, while the image bakes `/opt/ms-playwright`; the run now reuses the baked browsers and keeps a fallback install without `--with-deps` |

## Run 2 (`20261129-140912-cswf`) — clean

| | |
|---|---|
| Site | 114 screenshots, 30 axe runs, capture errors 0 |
| Axe | **`violations by impact: {}`** — critical 0, serious 0, moderate 0, minor 0 |
| Previously failing pages | `axe dark /concepts/pipeline/: 0` and `axe dark /reference/error-codes/: 0` |
| Extension | **6/6 surfaces** (workbench-enforce, status-bar, command-doctor, decisions-view, walkthrough, neutral-empty-folder), 6 screenshots, capture errors 0 |

Covered by the run: every page at 390x844, 1440x900 and 3440x1440, light and dark
(`localStorage['starlight-theme']` set before load), the search dialog open at every
viewport/theme, the mobile menu, the mermaid diagrams, a deliberate 404, a no-JS pass and a
forced-colors pass (16 extra screenshots), and the design-audit targets listed in
`report.json#designTargets` and `summary.md` (S-1425).

The raw output of both runs is scratch (`.copilot-tmp/visual/rc4-local{, -2}/`, gitignored):
`screens/*.png`, `report.json`, `summary.md`, `screens-vsix/*.png`, `report-vsix.json`,
`summary-vsix.md`, `vm.log`. The runs' own evidence stays addressable in the bucket under
`gs://brivio-e2e-runs-brivio-488003/axiom/runs/<run id>/`.
