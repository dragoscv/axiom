#!/usr/bin/env bash
# Startup script of the ONE-OFF bake VM for the AXIOM visual runner
# (driven by scripts/visual-cloud/bake-image.ps1). It installs everything the
# site capture AND the code-server VS Code extension capture need, then powers
# the VM OFF; the bake script snapshots the disk into image family
# `axiom-visual-runner` in the configured project.
#
# Why a dedicated image (S-1424): the site capture works on brivio's
# `brivio-e2e-runner` image, but `--vsix` needs a code-server (the browser VS
# Code) that brivio's image does not carry. Baking ONE axiom-owned image keeps
# the runner self-contained and lets a run boot straight into work.
#
# Versions arrive as instance metadata so the image matches the repo, never a
# value typed here twice (same rule as brivio's bake-image.sh).
set -euxo pipefail
exec > >(tee -a /var/log/axiom-bake.log) 2>&1

md() { curl -fsS -H 'Metadata-Flavor: Google' "http://metadata.google.internal/computeMetadata/v1/instance/attributes/$1"; }
RUN_PREFIX="$(md run-prefix)"
NODE_VERSION="$(md node-version)"
PNPM_VERSION="$(md pnpm-version)"
PW_VERSION="$(md playwright-version)"
CODE_SERVER_VERSION="$(md code-server-version)"

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends \
  git curl ca-certificates jq unzip zstd xz-utils ripgrep \
  fonts-noto-color-emoji fonts-liberation tzdata

# Node (exact version, not a distro package) + pnpm.
curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" \
  | tar -xJ -C /usr/local --strip-components=1
node --version
npm install -g "pnpm@${PNPM_VERSION}"

# Playwright chromium + OS deps in a shared, world-readable path. A browser
# built for another Playwright version refuses to run, so the version is the
# one the runner pins (PW_VERSION in run.mjs).
export PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
echo 'PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright' >> /etc/environment
npx -y "playwright@${PW_VERSION}" install --with-deps chromium
chmod -R a+rX /opt/ms-playwright

# code-server — the browser VS Code the `--vsix` capture drives with Playwright.
# Installed from the pinned GitHub release tarball (no apt repo, no systemd unit:
# the runner starts it per-run with `--bind-addr`).
curl -fsSL "https://github.com/coder/code-server/releases/download/v${CODE_SERVER_VERSION}/code-server-${CODE_SERVER_VERSION}-linux-amd64.tar.gz" \
  | tar -xz -C /opt
ln -sf "/opt/code-server-${CODE_SERVER_VERSION}-linux-amd64/bin/code-server" /usr/local/bin/code-server
code-server --version

# Marker the bake driver polls (serial output is unreadable once TERMINATED).
echo "bake ok node=${NODE_VERSION} pnpm=${PNPM_VERSION} playwright=${PW_VERSION} code-server=${CODE_SERVER_VERSION}" \
  > /tmp/bake-result.json
gcloud storage cp -q /tmp/bake-result.json "${RUN_PREFIX}/bake.ok" || true
echo "BAKE_OK"
# Power off so bake-image.ps1 can snapshot the disk into the image family.
shutdown -h now
