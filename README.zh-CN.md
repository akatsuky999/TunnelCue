<h1 align="center">
  <img src="docs/images/logo.svg" width="72" height="72" alt=""><br>
  TunnelCue
</h1>

<p align="center"><a href="README.md">English</a> &nbsp;·&nbsp; <strong>简体中文</strong></p>

TunnelCue 是一款面向 SSH 访问受限环境的 VS Code 插件。它让本地 Mac 上的官方 Codex Agent 通过 [VS Code Remote Tunnels](https://code.visualstudio.com/docs/remote/tunnels) 直接在远程 Linux 服务器上修改代码、执行命令。

ChatGPT 登录和模型请求都由 Mac 处理。Linux 服务器无需访问 OpenAI，也无需保存 OpenAI 凭据。

## 快速开始

已发布的 v0.1.0 安装包和侧栏仍叫 **TunnelCodex**。从当前源码构建的版本显示为 **TunnelCue**。

需要 Mac 版 VS Code 1.150+、支持应用授权的 ChatGPT 账号，以及可通过 Tunnel 连接的 Linux 服务器（x86-64 或 ARM64）。

<details>
<summary>从源码打包（已有 VSIX 可跳过）</summary>

在 Mac 上安装 Node.js 24，进入仓库根目录执行以下命令。安装包在 `dist/` 目录中。

```sh
npm ci --ignore-scripts
npm run package
```

</details>

1. 在 Mac 上安装官方 [Codex 扩展](https://marketplace.visualstudio.com/items?itemName=openai.chatgpt)。从 **Releases** 下载 `TunnelCodex-0.1.0.vsix`，通过 **扩展 → … → 从 VSIX 安装…** 安装。

2. 通过 Tunnel 打开一个可信的项目文件夹，在插件侧栏点 **连接项目**。如果提示安装执行器，选 **安装到当前 Tunnel**。

3. 核对主机、用户和目录，点 **确认并绑定**。在 Mac 上选择 **Continue with ChatGPT**，按提示确认套餐用量。

> 发送「只运行 `pwd` 和 `uname -s`」，应看到远端项目路径和 `Linux`。

<details>
<summary>界面预览</summary>

<p align="center">
  <img src="docs/images/setup.png" width="250" alt="连接远端项目">
  <img src="docs/images/live.png" width="250" alt="查看命令输出和执行计划">
</p>

</details>

提示词、文件内容和命令输出可能由 Mac 发给 OpenAI。详见[数据与权限](SECURITY.md)。

[常见问题](docs/troubleshooting.md) · [构建与测试](CONTRIBUTING.md) · [Apache-2.0](LICENSE) · [第三方许可](THIRD_PARTY_NOTICES.md)
