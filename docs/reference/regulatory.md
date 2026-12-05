# Regulatory and export notes

*Non-legal notes on the name, the cryptography, the data flow and the licence, with the questions that need a lawyer. Nothing here is legal advice.*

## Name and affiliation

AXIOM is an independent project by Dragos Catalin Vladulescu. It is **not affiliated with, endorsed
by, or sponsored by Axiom, Inc.** (`axiom.co`), which ships an unrelated CLI also named `axiom`. To
avoid a collision on `PATH`, AXIOM's bin is also installed as **`axgate`**; when another `axiom` is
first on `PATH`, call AXIOM as `axgate`.

Trademark clearance for the name, and whether the `axgate` / `axiom-gate` aliases plus this
disclaimer are sufficient, is a legal question tracked as work for a lawyer and not answered here.

## Cryptography and export control

| What | Detail |
|---|---|
| Algorithms | Ed25519 signatures (DSSE envelopes); sha256 for every digest; HMAC for daemon-response authentication and the trust-state anchor; optional Sigstore keyless signing. |
| Where it comes from | Node's built-in `crypto` (OpenSSL). AXIOM's npm package has **no runtime dependencies**; Sigstore keyless is an optional module you install yourself. |
| Key material | Private keys are written `0600` by `axiom keys gen` and never leave the machine unless you move them. The trust store (`.axiom/trust/keys.json`) holds public keys only. |

Cryptographic software is export-controlled in many jurisdictions. AXIOM uses **standard,
publicly available, mass-market** algorithms for authentication and integrity, which usually falls
under an export licence exception or self-classification, but the classification is yours to make
(and to record). AXIOM ships no encryption of user data at rest beyond the optional signing of
attestations.

## Data protection

- **Local only.** AXIOM processes files on the machine it runs on. There is no account, no server
  and no telemetry; nothing is transmitted unless you run a `ref` fetch with `--allow-net`.
- **What is recorded.** The decision journal records which rule decided, on which path, for which
  session, with the command **redacted**; the apply journal records digests and steps, not file
  content. See [what AXIOM stores](../concepts/what-axiom-stores.md).
- **Personal data.** Content rules (`content.noSecrets`, which also covers PII patterns) detect
  personal and secret data in what an agent is about to write, but AXIOM does not classify data or
  act as a processor of your records. If your journal path or repository contains personal data,
  retention and access control are yours: set `journal.retentionDays` and `axiom gc`.
- **Roles.** Deploying AXIOM does not, by itself, create a controller or processor relationship with
  the AXIOM project; there is no service to contract with.

For the framework-by-framework view, see the [compliance mapping](compliance.md).

## Licensing

- AXIOM is released under the **MIT licence**; see [LICENSE](../../LICENSE).
- The published packages share one version and release together. Third-party notices are derived
  from the bundle graph and shipped in the tarball (`axiom licenses` prints them).
- Using AXIOM does not relicense anything you run through it, and it does not add a licence header
  to the files it writes.

## What still needs a person

- Trademark watch and any clearance opinion for the project name.
- An export self-classification record for your jurisdiction, if you redistribute AXIOM or its
  binaries.
- A determination of whether your use of an agent, and of AXIOM's logging, falls inside a specific
  regulation (the [compliance mapping](compliance.md) maps mechanisms, not legal status).

Legal templates and policies for the project itself live under `docs/legal/`; those are maintained
separately from this note.
