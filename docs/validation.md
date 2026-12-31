# Validation record · v0.1.0

TunnelCue v0.1.0 was repackaged after the name change. Use the checksums attached to the current release.

Validation used isolated environments. No production Tunnel, ChatGPT account, original project data, remote jobs or pre-existing conversation histories were used for these tests.

## TunnelCue compatibility check

The renamed source passed 249 tests, including restoration of a synthetic checkpoint with the former client name and rejection of lookalike names. The official Mac CLI resumed the same thread using a local model fixture. Browser checks and installation tests in empty VS Code profiles also passed. In separate temporary VS Code profiles, installing the renamed VSIX files over the earlier v0.1.0 packages updated both display names without a forced install. Both extension IDs and the Linux transport protocol are unchanged.

## Results for v0.1.0

| Scope | What was exercised | Result |
| --- | --- | --- |
| Node tests | 249 tests covering trust, bindings, approval receipts, malformed messages, OAuth, token rotation, identity changes, streams, queues, storage, recovery, concurrent sessions and context changes | 249 passed, zero skipped |
| Browser and UI | Setup, account states, reconnection, keyboard focus, nested settings, seven layout sizes, font scaling, light, dark and high contrast themes, approvals, Markdown and live output | Passed |
| Long history | 121 turns, older/newer/latest navigation, retry control and preservation of a draft | Passed, at most 36 user turns rendered at a time |
| Concurrent output | Four synthetic streams, 128 MiB offered, subscriber switches and a delayed consumer | Passed, no updates attributed to a different conversation |
| Native macOS | Official Codex CLI `0.180.0-alpha.5.1` with localhost response fixtures, temporary homes and synthetic tokens | Passed, including real app-server process restart, PNG input, interruption, compaction and verified history |
| Context resize | Requested 512000, 872000 and 333333 tokens, with the original thread and history checked on every change | Reported 486400, 828400 and 316666 respectively in this fixture |
| Linux executors | Unpacked release binaries, ELF hashes, sandbox helper, pairing expiry, message authentication, native commands, random file write/readback and cleanup | Passed on ARM64 and emulated x86-64 |
| Mac ↔ Linux | Official Mac app-server, production relay, protocol and Linux command handler. Real sandboxed executor on a disposable Linux guest, synthetic model stream | Passed for ARM64 and x86-64, in both approval modes |
| Installation | VS Code 1.151.1 CLI with a temporary home and separate empty user and extension directories. Installed host and extracted companion into independent layouts | Passed, including installed runtime imports and exact payload checks |
| Release | Dependency and source checks, explicit VSIX entry comparison, executor and helper digests, nested VSIX hash and SHA256SUMS | Passed |

The Mac host used Apple Silicon, Node.js 24.15.0 and npm 11.12.1. The temporary guests used Alpine Linux 3.25.1 and Node.js 26.15.1 with only loopback networking. The x86-64 kernel ran through QEMU. The Linux process ran as a non-root account. The upstream executor and sandbox helper are pinned to `0.179.0-alpha.5.1`.

## Sidebar revision

The current build passed the Mac and browser suites again, including a draft edit while a connection check blocks sending. The source and both VSIX contents were checked for comments. Copyright notices remain in the accompanying notices and licenses. Babel syntax comparisons and a Clang token comparison verified the comment removal pass.

The Linux guest results above were collected for the preceding 0.1.0 review build. The current revision retained the four executable digests and the Linux runtime logic. The Linux guest tests were not repeated for the sidebar or naming changes.

## Boundaries of these results

The cross-system harness substituted a local serial link for the VS Code Tunnel transport. The extension command handler, signed protocol, native subprocesses, generated patches, Linux file readback and Mac process restart were real. The simulated model emitted controlled tool calls. A fresh Agent restored the original thread, earlier tool results and request-approval mode.

The installation check validates the VSIX files and VS Code CLI installation layouts. It does not establish automatic deployment by a particular production Tunnel, organization policy or live marketplace account. No real OAuth grant, live OpenAI inference, online entitlement, token speed or remote service availability was tested. A synthetic timing sample is not a model latency benchmark. Intel Macs were not exercised.

Use the [manual acceptance checklist](acceptance.zh-CN.md) for the remaining live checks. Reproduction commands are in [CONTRIBUTING.md](../CONTRIBUTING.md).
