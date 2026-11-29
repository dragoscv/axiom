# AGENTS.md - axiom

The one file an agent reads before touching this repository. Keep it short: state what is
non-obvious and link to the deeper docs instead of inlining them.

## What this is

TODO: one short paragraph. What the project is, who uses it, and what "working" means.

## Commands

Run these from the repository root. Swap the package manager if this project does not use pnpm.

    pnpm install      # install dependencies
    pnpm dev          # start the development loop
    pnpm test         # run the unit tests
    pnpm lint         # lint
    pnpm typecheck    # type-check

## Layout

    src/        application and library code
    test/       tests (mirrors src/)
    docs/       the documentation index is docs/README.md
    AGENTS.md   this file

## Invariants

Rules that are cheap to follow and expensive to get wrong. Add your own:

- Never commit a real secret. `.env*` is git-ignored with `!.env.example` as the committed template.
- Never overwrite an existing file as a side effect of a tool run.
- Line endings are pinned by `.gitattributes` (`* text=auto eol=lf`); do not fight it.
- A change is not done until the verifying command has been run and its output seen.

## Where the deeper docs live

- `docs/README.md` - the index of every document.
- `docs/adr/` - decisions that are expensive to reverse, one file each.
- `docs/runbooks/` - how to deploy, roll back, rotate a secret and recover.

<!-- Replace every TODO above and delete the sections that do not apply. -->
