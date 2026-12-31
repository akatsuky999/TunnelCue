# Third-party software

| Component | Distribution | License and notices |
| --- | --- | --- |
| [Marked 18.4.2](https://github.com/markedjs/marked) | Local Markdown renderer in the Mac extension | MIT. See `source/marked.LICENSE.txt`. |
| [jose 6.3.1](https://github.com/panva/jose) | Web API implementation in the Mac extension | MIT. See `source/vendor/jose/LICENSE.md`. |
| [OpenAI Codex](https://github.com/openai/codex/releases/tag/rust-v0.179.0-alpha.5.1) | Unmodified `codex-exec-server` Linux musl executables for x86-64 and ARM64 in the Executor VSIX | Apache-2.0. See `remote/LICENSE-Codex`, `remote/LICENSE-NOTICE` and `remote/NOTICE.txt`. The source tree contains checksums and build instructions. |

The Linux package also includes the unmodified [Codex Bubblewrap helper](https://github.com/openai/codex/tree/rust-v0.179.0-alpha.5.1/codex-rs/bwrap) for both architectures. Bubblewrap 0.11.2 is LGPL-2.0-or-later. Its C sources, license, the Rust wrapper, build script and relinking instructions are under `remote/third_party/`. See `remote/third_party/BUILDING.md`.

The included source copies omit comments. Original copyright notices are retained in `source/NOTICE`, `remote/NOTICE.txt` and the license files above. Both Linux executables for each architecture are unmodified.

In installed extensions, the corresponding files are relative to the extension root. The Mac VSIX carries a copy of the Executor VSIX as `bundle/executor.payload`. The latter is a ZIP archive containing the Linux notices.

VS Code, Remote Tunnels, the macOS Codex CLI and ChatGPT are separate products. Their owners retain their trademarks. This project is independent and is not endorsed by OpenAI or Microsoft. Development dependencies are listed in `package-lock.json` and are excluded from both extension runtimes.
