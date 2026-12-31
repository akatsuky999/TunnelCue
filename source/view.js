'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

exports.html = () => {
  const nonce = crypto.randomBytes(24).toString('hex');
  const load = (file) => fs.readFileSync(path.join(__dirname, file), 'utf8');
  return `<!doctype html><html lang="zh-CN"><head>
 <meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src data:; base-uri 'none'; form-action 'none'">
 <meta name="viewport" content="width=device-width,initial-scale=1">
 <title>TunnelCodex</title><style nonce="${nonce}">${load('chat.css')}\n${load('activity.css')}
${load('live.css')}\n${load('setup.css')}</style></head>
 <body data-onboarding="loading">
 <section id="setupScreen" aria-labelledby="setupHeading" hidden>
  <div id="setupInner">
   <div id="setupBrand" aria-hidden="true">${load('tunnel.svg')}</div>
   <h1 id="setupHeading">TunnelCodex</h1>
   <div id="route">
    <div class="routeHosts">
     <span class="endpoint" data-icon="laptop">Mac</span>
     <span class="routeLink" data-icon="routeTo" aria-hidden="true"></span>
     <span class="endpoint" data-icon="terminal"><bdi id="tunnelName"></bdi></span>
    </div>
    <bdi id="tunnelPath"></bdi>
   </div>
   <p id="setupError" role="alert" hidden></p>
   <div id="setupActions">
    <button id="bindServer" class="primary">连接项目</button>
    <button id="showOfficial" data-icon="external" class="primary" hidden>查找 Codex 扩展</button>
    <button id="retrySetup" hidden>重新检查</button>
   </div>
   <div id="setupLinks">
    <button id="installExecutor">安装执行器</button>
    <button id="manageServers">管理服务器</button>
   </div>
  </div>
 </section>
 <header>
  <button id="back" data-icon="sidebar" title="对话历史" aria-controls="history" aria-expanded="false"></button>
  <button id="thread" title="对话历史"><span id="heading">对话</span><span data-icon="down"></span></button>
  <button id="more" data-icon="more" title="对话操作"></button>
  <button id="checkpoint" data-icon="checkpoint" title="会话恢复点" aria-haspopup="dialog" aria-expanded="false" hidden></button>
  <button id="usage" title="上下文用量"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="6.3"></circle><circle id="used" cx="10" cy="10" r="6.3" pathLength="100" transform="rotate(-90 10 10)" stroke-dasharray="0 100"></circle></svg></button>
  <button id="settings" data-icon="settings" title="设置"></button>
  <button id="new" data-icon="plus" title="新对话 (⌘⌥N)" aria-keyshortcuts="Meta+Alt+N"><span>新对话</span></button>
 </header>
 <form id="rename" hidden><input id="name" aria-label="对话名称" maxlength="100" required><button id="renameCancel" type="button">取消</button><button class="primary" type="submit">保存</button></form>
 <div id="historyError" role="alert" hidden><span id="historyMessage"></span><button id="retryHistory" hidden>重新加载历史</button></div>
 <button id="restoreAlert" hidden><span id="restoreMessage"></span><span data-icon="right"></span></button>
 <button id="handoff" hidden aria-live="polite"><span id="handoffMark"></span><span id="handoffStatus"></span><span id="handoffTitle" class="clip"></span><span id="handoffCount"></span><span data-icon="right"></span></button>
 <section id="history" aria-label="对话历史" hidden>
  <div id="historyTools">
   <div id="searchBox"><span data-icon="search"></span><input id="filter" type="search" placeholder="搜索标题或摘要" aria-label="搜索对话" maxlength="200"></div>
   <nav id="historyTabs" aria-label="筛选对话">
    <button id="recentTab" aria-pressed="true">最近</button>
    <button id="activeTab" aria-pressed="false">进行中 <span id="activeCount"></span></button>
    <button id="archivedTab" aria-pressed="false">已归档</button>
   </nav>
  </div>
  <div id="threads"></div>
 </section>
 <main id="main">
  <section id="intro" hidden>
    <div id="welcomeMark" aria-hidden="true">${load('tunnel.svg')}</div>
    <h2 id="welcome">TunnelCodex</h2>
    <p id="help" role="status" hidden></p>
    <div id="quick">
     <button data-icon="tree" data-prompt="梳理当前项目的结构，指出入口文件和运行方式。">了解项目结构</button>
     <button data-icon="terminal" data-prompt="只读检查项目的测试配置，列出可用的测试命令。">查找测试命令</button>
     <button data-icon="code" data-prompt="检查当前项目的未提交更改，标出潜在问题和对应行号。">审查代码更改</button>
    </div>
    <button id="connect" class="primary">连接项目</button>
  </section>
  <button id="earlier" hidden>查看更早的对话</button>
  <div id="messages" role="log" aria-live="off"></div>
  <button id="retryConnection" data-icon="restore" hidden>重新连接</button>
  <div id="liveTools" hidden></div>
  <div id="activity" role="status"></div>
  <div id="pageForward" hidden><button id="newer">查看较新的对话</button></div>
 </main>
 <footer id="footer">
  <button id="bottom" data-icon="arrowDown" title="滚动到底部" hidden></button>
  <button id="returnLatest" hidden data-icon="arrowDown">回到最新消息</button>
  <button id="ruleAlert" hidden></button>
  <div id="notice" role="alert" hidden></div>
  <div id="queue" hidden></div>
  <div id="pending" hidden>
   <strong id="action"></strong><div id="scope"></div><p id="hint"></p>
   <div class="actions"><button id="reject">拒绝</button><button id="approve" class="primary">允许一次</button></div>
  </div>
  <section id="planDock" aria-label="当前执行计划" hidden></section>
  <div id="bar">
   <button id="local" data-icon="laptop" title="模型与执行位置"><span id="state">TunnelCodex</span></button>
   <button id="projectBtn" data-icon="folder" title="当前工作区"><span id="folder"></span><span data-icon="down"></span></button>
   <div id="planUsage" hidden><button id="manageUsage" title="管理 ChatGPT 用量" aria-label="正在使用 ChatGPT 套餐，管理用量"><span>ChatGPT 套餐</span><span data-icon="external" aria-hidden="true"></span></button></div>
  </div>
  <div id="composer">
   <div id="steerMode" hidden><span>即时补充给当前轮次</span><button id="cancelSteer" data-icon="close" title="取消即时补充"></button></div>
   <div id="attachments" hidden></div>
   <textarea id="input" maxlength="24000" aria-label="向 TunnelCodex 提问" rows="2" placeholder="输入任务…"></textarea>
   <div id="controls">
    <button id="plus" data-icon="plus" title="添加文件、选区或图片"></button>
    <button id="permission" aria-haspopup="menu" aria-expanded="false" title="权限"><span id="mode"></span></button>
    <button id="model" aria-haspopup="dialog" aria-expanded="false" title="模型和推理强度"><span id="modelName"></span><span id="effort"></span></button>
    <button id="send" data-icon="send" title="发送"></button>
    <button id="interrupt" data-icon="stop" title="停止生成" hidden></button>
   </div>
   <input id="photos" type="file" multiple accept="image/png,image/jpeg,image/webp" hidden>
  </div>
 </footer>
 <section id="rulesPanel" role="dialog" aria-modal="true" aria-label="项目规则" hidden>
 <div class="ruleHead"><button id="exitRules" data-icon="back" title="返回"></button><strong>项目规则</strong><span id="ruleMark"></span></div>
 <div class="ruleBody">
 <p id="ruleScope"></p>

 <div class="tabs"><button id="sourceTab">编辑</button><button id="previewTab">预览</button><button id="compareTab">比较</button><select id="ruleHistory" aria-label="历史版本"></select></div>
 <textarea id="rulesText" spellcheck="false" aria-label="Markdown 永久规则" placeholder="用 Markdown 编写项目规则"></textarea>
 <div id="rulesPreview" class="assistant" hidden></div>
 <div id="ruleMeta"><span>规则将发送至 OpenAI，请勿填入密钥。</span><span id="ruleStats"></span></div>
 <small id="ruleStatus" role="status"></small>
 <div class="endActions"><button id="resetRules">放弃更改</button><button id="saveRules" class="primary">保存规则</button></div>
 </div></section>
 <div id="menu" role="menu" hidden></div>
 ${['marked.js', 'markdown.js', 'icons.js', 'panels.js', 'motion.js', 'activity.js', 'live-ui.js', 'chat.js'].map((x) => '<script nonce="' + nonce + '">' + load(x) + '</script>').join('')}</body></html>`;
};
