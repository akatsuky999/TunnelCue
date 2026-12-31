# Linux sandbox helper source

The packaged, unmodified `bwrap` executables are the Linux musl artifacts from the [OpenAI Codex release](https://github.com/openai/codex/releases/tag/rust-v0.179.0-alpha.5.1).

This directory includes the C sources and headers compiled by the upstream build, the Rust wrapper and its build script from [codex-rs](https://github.com/openai/codex/tree/rust-v0.179.0-alpha.5.1/codex-rs). The small workspace manifest in this directory allows rebuilding the helper separately. The C files are Bubblewrap 0.11.2 under LGPL-2.0-or-later. See `vendor/bubblewrap/COPYING` and the original source attributions in `../NOTICE.txt`. The source copy omits comments. The wrapper is part of Codex, see `../LICENSE-Codex` and `../LICENSE-NOTICE`.

To build or relink on Linux, install a Rust toolchain supporting edition 2024, Cargo, a C compiler, pkg-config and the development files for libcap. From this directory run `cargo build --release -p codex-bwrap`. The result is `target/release/bwrap`. Verify that `bwrap --version` reports Bubblewrap. A custom helper will have a different digest. The production distribution verifies the exact helper selected by the associated upstream executor. A matched custom build also requires rebuilding Codex using its [upstream instructions](https://github.com/openai/codex/tree/rust-v0.179.0-alpha.5.1) and updating the project manifests.

No compiler or build dependency is needed to use the packaged extension.
