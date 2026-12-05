# Rust standard library attribution

The native `axiom-hook` gate client ships as five platform packages
(`@codai/axiom-hook-darwin-arm64`, `-darwin-x64`, `-linux-arm64`, `-linux-x64`, `-win32-x64`). Each
binary is built from the Rust crate `crates/axiom-hook` and links the **Rust standard library**
(`std`, plus `core` / `alloc`) **statically** into the executable.

The Rust standard library is distributed under the **MIT OR Apache-2.0** dual licence. Both are on
the [allow-list](license-policy.md), so this is a permitted attribution obligation, not a copyleft
one. No part of the Rust standard library has to be published by AXIOM.

## What we attribute

- **Component:** Rust standard library (`rust-lang/rust`: `library/std`, `library/core`,
  `library/alloc`), built with the toolchain that satisfies `crates/axiom-hook/Cargo.toml`
  (`edition = "2024"`, `rust-version = "1.85"`).
- **Licence:** MIT OR Apache-2.0 (choose either). Upstream texts:
  <https://github.com/rust-lang/rust/blob/master/LICENSE-MIT> and
  <https://github.com/rust-lang/rust/blob/master/LICENSE-APACHE>.
- **Form:** statically linked; source is available from the upstream repository above.

Alongside `std`, the binary links the crates declared in `crates/axiom-hook/Cargo.toml`. The crate
itself is `MIT` (see `crates/axiom-hook/Cargo.toml`), and this note covers the standard library,
whose licence its manifest cannot express.

## How this is kept true

- `crates/axiom-hook/Cargo.toml` pins the edition and the minimum compiler version; changing either
  is a reviewed change, and a `Cargo.lock` records the exact crates linked.
- Each hook package declares `license: MIT` in its `package.json`, checked by
  `scripts/check-notices.mjs`. The `licenses` CLI verb prints the third-party notices for the
  JavaScript bundles; the Rust side is covered by this note.
