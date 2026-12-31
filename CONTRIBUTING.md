# Development

Use macOS for the host tests. The packaged extensions run with VS Code's runtime. To develop and build, use a current Node.js 24 installation with npm, `curl`, `tar` and `unzip`. The UI suite uses Google Chrome in headless mode. The native integration tests use the local official Codex extension and a loopback model fixture.

## Build a local review

```sh
npm ci --ignore-scripts
npm run verify:mac
```

The verification command tests and packages locally. It neither publishes a package nor installs anything in your everyday VS Code profile. Its CLI smoke test creates separate temporary user and extension directories. Run it from a fresh checkout with test data only.

| Command | Purpose |
| --- | --- |
| `npm run audit:source` | Inspect the public source tree for source comments, local paths, credential patterns, unexpected files and unpinned dependencies. |
| `npm test` | Run the Node test suite, including synthetic OAuth, server bindings, native protocol checks, UI events and encrypted history. It needs permission to open a loopback callback on macOS. |
| `npm run package` | Produce the host VSIX, companion VSIX and `dist/SHA256SUMS`. |
| `npm run audit:public` | Compare each release entry to its reviewed source or pinned digest. Check the embedded VSIX and release checksums. |
| `npm run test:ui` | Run browser interaction, long-history, rendering and multi-conversation stream tests. Optional screenshot output can be supplied after `--`. |
| `npm run test:native` | Exercise the official Mac app-server with synthetic tokens and local model fixtures. |
| `npm run test:vsix` | Verify both installation layouts with the VS Code Desktop CLI, using temporary directories. |
| `npm run test:linux` | Run inside a disposable x86-64 or ARM64 Linux system with Node.js and `unzip`, after placing the matching Executor VSIX under `dist/`. No npm dependencies, model or VS Code account are needed for this test. |
| `npm run verify` | Run the source audit, unit tests, packaging and release audit on the Mac. |

The CLI test expects VS Code in the standard macOS Applications directory. The optional serial fixture in `tests/linux.cjs` is for an isolated VM test harness only. Never expose it over an external network or run it on a production server.

## Reproducibility

Both runtime manifests are pinned to the same [Codex release](https://github.com/openai/codex/releases/tag/rust-v0.179.0-alpha.5.1). The build verifies the SHA-256 of each downloaded archive and extracted executable. It stages the two Linux executors and their matching sandbox helpers, packages the companion and embeds that exact VSIX in the Mac package. A fixed ZIP timestamp and UTC time zone make same-toolchain builds comparable.

The first package build fetches official assets over HTTPS. To rebuild offline, provide verified archives in `.cache/`. For each `target` listed in `remote/runtime.json` use `codex-exec-server-<target>.tar.gz` and `bwrap-<target>.tar.gz`. With dependencies installed, run `TUNNELCODEX_OFFLINE=1 npm run package`. Missing files or digest mismatches stop the build.

Review changes to `wire.js` and `runtime.json` in both extensions together. Include synthetic regression tests for any changes to storage, permissions, approval routing, cancellation or stream handling. Avoid recording real user identities, directories, inputs, tool logs or tokens.

## Preparing a release

1. Run the full verification suite from a clean checkout. Run the Linux checks on both architectures, then complete the live acceptance checklist in a disposable project.
2. Review the files Git will include, including images and third-party notices. Check the author and committer names and emails locally before the first commit. For privacy, use a public display name and your GitHub-provided noreply address.
3. Verify checksums with `(cd dist && shasum -a 256 -c SHA256SUMS)`. Exclude `dist/`, temporary data, dependency caches and compiled binaries from source control. Binary release assets are distributed separately.
4. Confirm the project name, publisher identity, license and upstream attributions before any public release. Do not publish build logs or real user data.
