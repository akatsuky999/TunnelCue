# Changelog

## 0.1.0

TunnelCue is the new name for this release. The v0.1.0 tag and installers were updated in place. Use the current `SHA256SUMS` to verify downloads.

- Preserve the existing extension IDs, server bindings and encrypted conversations.
- Bind one trusted VS Code Remote Tunnels project at a time. Manage saved bindings and open another project in a new window.
- Run the official Codex app-server on macOS. Keep ChatGPT sign-in and OpenAI requests on the Mac, with command and file execution on Linux.
- Bundle verified Linux x86-64 and ARM64 executors with their matching Bubblewrap helpers, installation support and a separate fallback VSIX.
- Default to request approval and reset elevated access after reconnect or restart.
- Preserve streaming progress, command output, execution plans, queues, steering, concurrent chats, context selection, history checkpoints and recovery.
- Separate credentials, rules, bindings, conversations and runtime directories. Reject stale sidebar actions after a project or account switch.
- Simplify connection, login, conversation and settings screens. Give context usage a meter and keep blocking reasons visible.
- Preserve drafts while a connection check is running.
- Add repeatable checks for source privacy, comment-free code, dependency pins, extension contents and isolated installation.
