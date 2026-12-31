# Security and privacy

## What to trust

Use only a trusted Mac, VS Code installation, Tunnel, Linux account, project and set of extensions. Confirm the full server identity before binding. Open one real project directory, preferably a disposable project for the first test.

The custom channel checks the peer, binary digests, message authentication and sequence numbers. The pairing secret travels through the same VS Code trust boundary. A malicious server, a process with the same account permissions or an untrusted extension can act outside the plugin's controls. A matching hostname is not proof of physical machine identity.

## Where data goes

| Data | Handling |
| --- | --- |
| OAuth registration and tokens | The Mac opens a system browser, validates a loopback callback and verifies the signed identity. VS Code SecretStorage holds credentials for this extension. The running official app-server receives a short-lived access token in its local environment. The relay is launched with an empty environment. |
| Server bindings | The local extension's global state records the Tunnel authority, Linux user, hostname, architecture, path and component identifiers. These are ordinary local settings. Do not share the VS Code user directory. |
| History and rules | The extension encrypts saved history and project rules on the Mac with AES-256-GCM. Keys are stored in SecretStorage. History is scoped to the ChatGPT subject, client and server binding. Rules are scoped to the server binding and are shared between ChatGPT logins for that binding. Inspect them when changing accounts. |
| Active sessions | The local app-server uses an isolated temporary home. Active rollout files can contain plaintext until cleanup. The Linux side creates temporary pairing and execution state. Crashes, forced exits and OS backups can leave residual files. |
| Prompts and tool data | Text, project rules, referenced files, images, commands and returned output may be sent from the Mac to OpenAI. The server receives operations and the data needed to perform them. No ChatGPT credential is required on Linux. |
| Project changes | Files and commands run as the Linux account. Changes can outlive a session. Stopping an Agent does not guarantee that detached processes or scheduled work stop. |

The extension does not provide telemetry or its own cloud backend. VS Code, the Tunnel, ChatGPT and other installed software have their own data practices. The absence of an OpenAI connection from the Linux companion does not prevent user commands or project scripts from making network connections.

## Permissions

- **Request approval** is the default for each new or restored connection. Permitted project reads and some simple inspection commands can run automatically. Review file edits, general commands, standard input and escalation requests. Read-only labels cannot establish that a shell profile, executable or repository is trustworthy.
- **Full access** is a temporary user choice. The Linux user can have access to other directories, services, network resources and credentials. Avoid using privileged Linux accounts. Return to request approval when done.
- The Mac's official Agent is configured with a single remote environment and local execution disabled. The extension still needs to run local helper processes and handle local authentication and storage.
- A lost connection never authorizes replay of a write. Inspect files and running jobs before retrying a failed or interrupted operation. File conflict detection coordinates conversations in a single extension host. It is not a system-wide file lock.

## Removing access

Use **TunnelCodex → 退出本插件授权** on the Mac to revoke the current authorization and clear the session. If remote revocation cannot be confirmed, review connected apps in ChatGPT. The local host identifier and previous client binding are retained for subsequent sign-in. Removing a server binding does not delete history, rules, keys or remote projects. Delete unwanted conversations in the sidebar before removing a binding. Keep backups only in a location suitable for confidential data.

## Reporting a problem

Keep sensitive reports private. Use a private security advisory if the distribution repository has one enabled, or the private channel through which you received the build. Include versions, platform, permission mode and a minimal synthetic reproduction. Never attach tokens, callback URLs, profile folders, pairing data, conversation snapshots, private source or raw logs from a real project.
