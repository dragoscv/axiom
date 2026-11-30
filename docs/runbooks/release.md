# Runbook: cut a release

What this repository actually does, not what it could do. The version is named in more than one place,
and the release is automated by changesets.

## Surfaces that name the version

| surface | what it holds |
| --- | --- |
| `package.json` (root) | `version` - the version every workspace package is published under |
| `packages/*/package.json` | the published packages, including the seven `axiom-hook-*` platform packages |
| `apps/site/package.json` | the site, versioned with the workspace |
| `CHANGELOG.md` | the human-readable history |
| git tag + GitHub release | `v<version>` |
| npm | the published tarballs |

## Steps

1. `pnpm changeset` - describe the change and pick the bump. CI REQUIRES a changeset on every pull
   request (`scripts/check-changeset-present.mjs`), so this is not optional and not done at release
   time.
2. Merge. `.changeset/config.json` decides the grouping and the changelog format.
3. `pnpm changeset version` - consumes the changesets into `CHANGELOG.md` and bumps every
   `package.json` at once. Do not hand-edit versions: a missed package ships a wrong version.
4. `pnpm build` and `pnpm test` on the bumped tree.
5. `pnpm changeset publish` - publishes the packages and tags the release.
6. Verify: the npm page for the version exists, the tag points at the release commit, and the
   changelog section is present. A publish job that exits 0 while the registry has no such version is
   a failure with the wrong exit code.

## When it goes wrong

- **A version is missing from npm**: re-run `pnpm changeset publish`; nothing partial is left behind
  because each package publish is independent.
- **A package was skipped**: the `.changeset/config.json` ignore list is the first suspect.
