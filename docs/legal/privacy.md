---
title: Privacy
description: What the AXIOM documentation site and the AXIOM tool do and do not collect.
---

AXIOM collects nothing. This page records that, and names the one place a network request can
happen.

## The AXIOM tool

AXIOM runs on your machine and judges writes and shell commands before they run. It sends **no
telemetry** and no usage data anywhere. It reads and writes only the roots you allow and the local
`~/.axiom/` state directory (journal and sessions). The only outbound network access is a `ref`
source fetch you opt into explicitly with `--allow-net`.

It sets no cookies and writes no non-essential storage on any surface.

## This documentation site

The documentation site (this site) is static. It sets **no cookies**, runs **no analytics** and
loads **no third-party scripts**. Fonts are self-hosted (`@fontsource`), so no request leaves for a
font CDN and no visitor IP is shared with one. There is no non-essential storage, so there is
nothing to consent to and no cookie banner is shown.

## Contact

Questions and data requests go through the repository:
[dragoscv/axiom issues](https://github.com/dragoscv/axiom/issues).
