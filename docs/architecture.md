# Architecture

## One Agent, two extension hosts

```text
Mac                                             Linux
VS Code Desktop                                 VS Code Server
  TunnelCue (UI) ─────── Remote Tunnel ──────── TunnelCue Executor
      │           signed VS Code commands          │
      │           and workspace file APIs          │ stdio
      ├─ local Unix socket relay                   └─ codex-exec-server
      ├─ official Codex app-server                    ├─ filesystem
      │      └─ HTTPS → OpenAI                        └─ processes and sandbox
      └─ local SecretStorage and encrypted files
```

The UI extension (`tunnelcodex.tunnelcodex`) runs in VS Code's local extension host. The companion (`tunnelcodex.tunnelcodex-executor`) runs in the workspace extension host. VS Code owns Tunnel authentication and connectivity. TunnelCue does not open an SSH session, forward an application port, start a public server, or require a second model client on Linux.

The official Mac app-server supplies thread management and tool orchestration. The Mac makes the HTTPS requests for ChatGPT authorization, model discovery and inference. Inference is performed by OpenAI. Linux runs the official execution component from the pinned distribution. The connection can be tested independently of registration.

## Upgrade compatibility

TunnelCue keeps the v0.1.0 extension IDs, command identifiers, storage keys and transport protocol so existing installations retain their bindings and encrypted conversations. New sign-ins request the TunnelCue name. A registration created before the rename can retain its original label. Restoring a checkpoint accepts either exact client name and still validates the account scope, thread, provider, workspace and snapshot integrity.

## Binding a project

1. Check macOS, Remote Tunnels, a trusted workspace and a single canonical project. The Linux side checks its platform, architecture, current account, hostname and the directory's real path.
2. Inspect the companion without launching a shell. Show the detected peer to the user in native VS Code UI. Re-read it after confirmation to protect against a reconnect during the dialog.
3. Validate the official local CLI and its protocol in an isolated, credential-free directory. Match the executor and helper digests. Negotiate the remote endpoint and check native initialization, directory and heartbeat.
4. Store the approved binding locally. On subsequent attempts compare the Tunnel, path, user, hostname and architecture. A changed identity must be approved separately.

The command transports a random pairing identifier. The Mac reads a 32-byte, mode-0600 pairing file through VS Code workspace file APIs. The server unlinks it at start or after the pairing deadline. Requests and replies are authenticated with HMAC-SHA256. Sequence counters are independent for each operation. A signed start binds the peer details. A 90-second pairing deadline and 150-second execution lease bound abandoned state while the extension host is running. A timed-out operation is never blindly replayed.

These checks help detect stale, mixed and tampered messages. The user must still trust the server, the Tunnel, the Linux account, VS Code and installed extensions. The handshake cannot establish hardware identity.

## Per-conversation runtime

- The Mac creates a private temporary home for each app-server. Its configuration disables local execution, subagents and provider fallback. The relay uses the built-in macOS `nc` with a cleared environment over a local Unix socket. It receives no OAuth token.
- The Agent verifies the unique remote environment, working directory and permission receipts. Disconnection stops execution. A previous action with an uncertain outcome is left for review.
- Linux launches `codex-exec-server --listen stdio` with a separate state directory and an explicit environment. It runs with the connected user's privileges. Login scripts and programs may still load information from that account.
- The sidebar receives visible progress and incremental text. Tool details are fetched on demand. Live streams use a bounded tail and owner checks. Concurrent conversations in one local extension host coordinate overlapping writes.
- A size change builds a candidate session, verifies the original thread and history, then switches. Failure retains the original records. A smaller window may require compaction, a separate explicit operation.

## Source map

| Area | Files |
| --- | --- |
| Project trust and binding | `source/policy.js`, `source/servers.js`, `source/setup.js` |
| ChatGPT and local runtime | `source/account.js`, `source/oauth.js`, `source/runtime.js`, `source/agent.js` |
| Transport and execution | `source/channel.js`, `remote/server.js` and the identical `wire.js` and `runtime.json` in each extension |
| Sidebar and session lifecycle | `source/extension.js`, `source/chat.js`, `source/live-ui.js`, `source/timeline.js` |
| History and recovery | `source/history.js`, `source/conversations.js`, `source/rollout.js`, `source/recovery.js` |
| Window changes and rules | `source/resize.js`, `source/rules.js` |

Protocol references include the [ChatGPT sign-in flow](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) and [Codex app-server integration](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server).
