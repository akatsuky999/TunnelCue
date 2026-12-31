<h1 align="center">
  <img src="docs/images/logo.svg" width="72" height="72" alt=""><br>
  TunnelCue
</h1>

<p align="center"><strong>English</strong> &nbsp;·&nbsp; <a href="README.zh-CN.md">简体中文</a></p>

TunnelCue is a VS Code extension for environments where SSH access is restricted. It lets the official Codex agent on your Mac edit files and run commands on a remote Linux server through [VS Code Remote Tunnels](https://code.visualstudio.com/docs/remote/tunnels).

Your Mac handles ChatGPT sign-in and sends model requests to OpenAI. The Linux server needs no OpenAI connection or credentials.

## Quick start

The v0.1.0 release still uses the name **TunnelCodex**. Builds from this branch use **TunnelCue**.

You’ll need VS Code 1.150+ on macOS, a ChatGPT account that supports app authorization, and a working tunnel to Linux (x86-64 or ARM64).

<details>
<summary>Build from source if you don’t have the VSIX</summary>

On your Mac, use Node.js 24 and run these commands from the repository root. The packages appear in `dist/`.

```sh
npm ci --ignore-scripts
npm run package
```

</details>

1. Install the official [Codex extension](https://marketplace.visualstudio.com/items?itemName=openai.chatgpt) on your Mac. Download `TunnelCodex-0.1.0.vsix` from **Releases** and choose **Extensions → … → Install from VSIX…**.

2. Open one trusted project folder through the tunnel. Select **连接项目** (Connect) in the extension sidebar. If prompted, select **安装到当前 Tunnel** to install the bundled executor.

3. Check the host, user and folder, then click **确认并绑定** (Confirm). Choose **Continue with ChatGPT** on your Mac and review your plan usage.

> Ask “Run only `pwd` and `uname -s`.” You should see the remote project path and `Linux`.

<details>
<summary>Preview the sidebar</summary>

<p align="center">
  <img src="docs/images/setup.png" width="250" alt="Connect a Linux project">
  <img src="docs/images/live.png" width="250" alt="Follow command output and the execution plan">
</p>

</details>

Your Mac may send prompts, file contents and command output to OpenAI. See [Security and privacy](SECURITY.md).

[Troubleshooting](docs/troubleshooting.md) · [Build and test](CONTRIBUTING.md) · [Apache-2.0](LICENSE) · [Third-party licenses](THIRD_PARTY_NOTICES.md)
