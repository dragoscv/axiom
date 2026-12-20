# rename/ — retired brand term ratchet ("codai" -> "Codwen")

`codai-to-codwen.json` is the manifest (retired term, replacement, keep/skip patterns) for the **axiom** repo.
`codai-to-codwen.baseline.json` freezes the display occurrences that legitimately remain today; **the baseline
may only SHRINK**.

Gate (vendored shape; see scripts/ci/check-rename-display.mjs):
`node E:\gh\standard\bin\codwen.mjs rename gate --root . --manifest rename/codai-to-codwen.json --baseline rename/codai-to-codwen.baseline.json`

Refresh after removing debt:
`node E:\gh\standard\bin\codwen.mjs rename gate --root . --manifest rename/codai-to-codwen.json --baseline rename/codai-to-codwen.baseline.json --write-baseline`

Frozen at: display 144 -> baselined 144 (gate exit 0 on the frozen baseline).
