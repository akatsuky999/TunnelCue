'use strict';
const vscode = acquireVsCodeApi();
const $ = (id) => document.getElementById(id);
const input = $('input'),
  main = $('main'),
  menu = $('menu');
const labels = {
  none: '关闭',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: 'Max',
  persistent: 'Persistent',
};
const modes = { queue: '排队', steer: '即时补充', interrupt: '停止后发送' };
const keys = {
  enter: 'Enter 发送',
  cmdIfMultiline: '多行时 ⌘Enter 发送',
  cmdAlways: '始终 ⌘Enter 发送',
};
const basename = (path) => path?.split('/').filter(Boolean).pop() || '当前工作区';
let state = {},
  menuAt,
  historyOpen = false,
  images = [],
  draftTimer,
  noticeTimer;
const drafts = new Map(),
  pendingSends = new Map(),
  readingPositions = new Map();
let draftDirty = false;
const deferredThread = () => state.phase === 'draft' || state.phase === 'history';
const hasRun = (x) => x.approval || x.phase === 'running' || x.phase === 'connecting';
function flushDraft() {
  clearTimeout(draftTimer);
  if (!draftDirty || !state.id) return;
  const sending = pendingSends.get(state.id);
  if (!sending || input.value !== sending.value) post('draft', { text: input.value });
  draftDirty = false;
}
function inputChanged() {
  draftDirty = true;
  clearTimeout(draftTimer);
  draftTimer = setTimeout(flushDraft, 250);
  syncInput();
}
function rememberPosition() {
  if (!state.id || historyOpen || main.hidden) return;
  readingPositions.set(state.id, viewport.capture());
}
function restorePosition(id) {
  viewport.select(readingPositions.get(id));
  updateBottom();
}
function rememberComposer() {
  rememberPosition();
  flushDraft();
  if (!state.id) return;
  drafts.set(state.id, { value: input.value, images: [...images] });
}
function finishSend(msg) {
  const entry = [...pendingSends.entries()].find(([, send]) => msg.clientId === send.clientId);
  if (!entry) return;
  const [id, sent] = entry;
  pendingSends.delete(id);
  if (id !== state.id) {
    const saved = drafts.get(id);
    if (saved && msg.ok) {
      if (saved.value === sent.value) saved.value = '';
      saved.images = saved.images.filter((x) => !sent.images.includes(x));
    }
    if (!msg.ok) notice('后台对话未发送成功，请返回检查草稿。');
    return;
  }
  if (msg.ok) {
    if (input.value === sent.value) {
      input.value = '';
      draftDirty = false;
      clearTimeout(draftTimer);
    }
    images = images.filter((x) => !sent.images.includes(x));
  } else notice('未能发送，请核对提示后重试。');
  drawAttachments();
  syncInput();
}

const post = (type, extra = {}) =>
  vscode.postMessage({
    type,
    session: state.id,
    ...extra,
    ...(state.contextId ? { contextId: state.contextId } : {}),
  });
const show = (id, yes) => ($(id).hidden = !yes);
const text = (id, t) => ($(id).textContent = t || '');
const ready = () => state.phase === 'ready' && !state.applying && !state.staging && !state.resizing;
const modelReady = () => ready() || (state.phase === 'draft' && !busy());
const busy = () =>
  state.setup?.pending ||
  state.staging ||
  state.phase === 'running' ||
  state.phase === 'connecting' ||
  state.applying ||
  state.resizing;
const offline = () => !state.id || state.phase === 'offline' || state.phase === 'error';
const pref = (key) => state.preferences?.[key] || (key === 'follow' ? 'queue' : 'enter');
function notice(msg) {
  clearTimeout(noticeTimer);
  text('notice', msg);
  show('notice', true);
  noticeTimer = setTimeout(() => show('notice', false), 4200);
}
function button(title, key, fn, cls) {
  const b = node('button', cls || '');
  b.title = title;
  b.setAttribute('aria-label', title);
  if (key) b.appendChild(icon(key));
  b.onclick = fn;
  return b;
}
function closeMenu() {
  const restore = menuAt && menu.contains(document.activeElement) && menuAt.isConnected;
  show('menu', false);
  if (restore) menuAt.focus({ preventScroll: true });
  if (menuAt) {
    menuAt.setAttribute('aria-expanded', 'false');
    menuAt.removeAttribute('aria-controls');
  }
  menu.dataset.control = '';
  delete menu.dataset.awaitModel;
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', '选项');
  menuAt = null;
}
function popup(anchor, rows, force = false) {
  if (menuAt === anchor && !force) {
    closeMenu();
    return;
  }
  closeMenu();
  menuAt = anchor;
  menu.replaceChildren();
  for (const row of rows.filter(Boolean)) {
    if (row.nodeType === 1) {
      menu.appendChild(row);
      continue;
    }
    if (typeof row === 'string') {
      menu.appendChild(row === '-' ? node('div', 'line') : node('div', 'section', row));
      continue;
    }
    const [label, run, key, check, disabled, info, submenu] = row;
    const b = button(
      label,
      key,
      () => {
        closeMenu();
        run();
      },
      check ? 'selected' : '',
    );
    b.setAttribute('role', 'menuitem');
    b.disabled = !!disabled;
    b.appendChild(node('span', 'clip', label));
    if (info && info !== '›') {
      b.appendChild(node('span', 'tag', info));
      b.setAttribute('aria-description', info);
      b.title = label + ' · ' + info;
    }
    if (submenu || info === '›') {
      b.dataset.submenu = submenu || 'true';
      b.setAttribute('aria-haspopup', 'menu');
      b.appendChild(icon('right'));
    }
    if (check) b.appendChild(icon('check'));
    menu.appendChild(b);
  }
  menu.setAttribute('aria-label', anchor.getAttribute('aria-label') || anchor.title || '选项');
  positionMenu(anchor);
  const first = menu.querySelector('button:enabled');
  if (first) first.focus({ preventScroll: true });
}
function positionMenu(anchor) {
  if (!anchor.isConnected || !anchor.getClientRects().length) return closeMenu();
  const opening = menu.hidden || anchor.getAttribute('aria-expanded') !== 'true';
  const rect = anchor.getBoundingClientRect();
  const above = rect.top - 12;
  const below = window.innerHeight - rect.bottom - 12;
  const up = above >= below;
  const available = Math.max(above, below);
  menu.style.maxHeight = Math.max(40, Math.min(500, available)) + 'px';
  show('menu', true);
  menu.setAttribute('data-side', up ? 'top' : 'bottom');
  anchor.setAttribute('aria-expanded', 'true');
  anchor.setAttribute('aria-controls', 'menu');
  const width = menu.offsetWidth,
    height = menu.offsetHeight;
  const alignRight =
    anchor === $('model') ||
    (anchor !== $('permission') && rect.left + rect.width / 2 > window.innerWidth / 2);
  const left = Math.max(
    7,
    Math.min(window.innerWidth - 7 - width, alignRight ? rect.right - width : rect.left),
  );
  const y = up ? rect.top - height - 6 : rect.bottom + 6;
  menu.style.left = left + 'px';
  menu.style.top = Math.max(6, Math.min(window.innerHeight - height - 6, y)) + 'px';
  menu.style.transformOrigin =
    Math.max(0, Math.min(width, rect.left + rect.width / 2 - left)) +
    'px ' +
    (up ? 'bottom' : 'top');
  if (opening) menu.scrollTop = 0;
}
function projectMenu(el) {
  const { user, host } = state.setup || {};
  const machine = state.host || host;
  popup(el, [
    machine && (user ? user + '@' + machine : machine),
    state.project || '未选择项目',
    '-',
    ['检查连接', () => post('check'), 'laptop', false, busy() || state.setup?.pending],
    ['管理服务器', () => post('servers'), 'terminal', false, busy() || state.setup?.pending],
  ]);
}
let afterConnect = false;
function showControl(anchor, kind, role = 'dialog') {
  if (menuAt && menuAt !== anchor) closeMenu();
  menuAt = anchor;
  menu.replaceChildren();
  menu.dataset.control = kind;
  menu.setAttribute('role', role);
  anchor.setAttribute('aria-expanded', 'true');
}
function drawScale(model, chosen) {
  const levels = model.efforts || [];
  const label = node('div', 'level-label');
  label.id = 'reasoningTitle';
  const change = button('切换模型', null, () => modelList(model), 'model-current');
  change.append(node('span', 'clip', model.label || model.id), icon('right'));
  menu.append(label, change);
  const persistent = !!state.persistent;
  const hasPersistent = state.extras?.persistent && model.extras?.includes('persistent');
  const line = node('div', 'scale-line');
  let toggle;
  if (hasPersistent) {
    toggle = button(
      persistent ? '退出 Persistent' : '开启 Persistent，持续处理当前任务',
      null,
      () => post('persistent', { enabled: !persistent }),
      'infinity',
    );
    toggle.id = 'persistent';
    toggle.setAttribute('aria-pressed', String(persistent));
    toggle.appendChild(icon('infinity'));
    line.appendChild(toggle);
  }
  menu.appendChild(line);
  if (levels.length < 2) {
    label.textContent = persistent ? 'Persistent' : labels[levels[0]] || levels[0] || '默认';
    line.prepend(node('div', 'level-note', '固定强度'));
    return;
  }
  const range = node('input', 'level-input'),
    track = node('div', 'level-track'),
    dots = node('div', 'level-dots'),
    box = node('div', 'level-slider');
  range.type = 'range';
  range.disabled = persistent;
  box.classList.toggle('suspended', persistent);
  range.id = 'reasoning';
  range.min = '0';
  range.max = String(levels.length - 1);
  range.step = '1';
  range.value = String(Math.max(0, levels.indexOf(chosen)));
  range.setAttribute('aria-label', '推理强度');
  for (const effort of levels) {
    const dot = node('span', 'level-dot');
    dot.title = labels[effort] || effort;
    dots.appendChild(dot);
  }
  const adjust = () => {
    const index = Number(range.value),
      key = levels[index];
    label.textContent = persistent ? 'Persistent' : labels[key] || key;
    if (key === 'max' && !persistent) label.title = '深度推理，用量可能增加。';
    else label.removeAttribute('title');
    range.setAttribute('aria-valuetext', label.textContent);
    range.title = label.textContent;
    track.style.setProperty('--step', String(index / (levels.length - 1)));
    Array.from(dots.children).forEach((el, i) => el.classList.toggle('filled', i <= index));
  };
  range.oninput = adjust;
  range.onchange = () => {
    if (modelReady() && !state.persistent && state.model === model.id)
      post('model', { model: model.id, effort: levels[Number(range.value)] });
  };
  adjust();
  track.appendChild(dots);
  box.append(track, range);
  line.prepend(box);
  if (persistent) menu.appendChild(node('div', 'mode-detail', '持续模式已开启'));
}
function modelMenu(force = false) {
  if (force !== true && menuAt === $('model')) {
    closeMenu();
    return;
  }
  if (!modelReady() || !state.models?.length) {
    if (offline() || deferredThread()) {
      afterConnect = true;
      post('connect');
    } else if (!busy()) notice('模型列表暂不可用，请重新连接。');
    return;
  }
  const selected = state.models.find((x) => x.id === state.model);
  if (!selected) return modelList({});
  showControl($('model'), 'effort');
  menu.setAttribute('aria-label', '模型与推理强度');
  drawScale(selected, state.effort);
  positionMenu($('model'));
  ((state.persistent ? $('persistent') : $('reasoning')) || menu.querySelector('button')).focus({
    preventScroll: true,
  });
}
function modelList(current) {
  showControl($('model'), 'models', 'menu');
  menu.setAttribute('aria-label', '选择模型');
  const back = button('返回推理强度', 'back', () => modelMenu(true), 'list-head');
  back.appendChild(node('span', '', '选择模型'));
  menu.appendChild(back);
  let selected;
  for (const model of state.models) {
    const chosen = model.id === current.id;
    const b = button(
      model.label || model.id,
      null,
      () => {
        if (chosen) {
          modelMenu(true);
          return;
        }
        if (!modelReady()) return;
        menu.dataset.awaitModel = model.id;
        post('model', { model: model.id });
      },
      'model-option',
    );
    b.setAttribute('role', 'menuitemradio');
    b.setAttribute('aria-checked', String(chosen));
    b.appendChild(node('span', 'clip', model.label || model.id));
    if (chosen) {
      selected = b;
      b.appendChild(icon('check'));
    }
    menu.appendChild(b);
  }
  positionMenu($('model'));
  (selected || menu.querySelector('.model-option'))?.focus();
}
function readMenu() {
  const anchor = $('permission');
  if (menuAt === anchor) {
    closeMenu();
    return;
  }
  showControl(anchor, 'permissions', 'menu');
  menu.setAttribute('aria-label', '执行权限');
  const head = node('div', 'approval-heading');
  const more = button(
    '权限说明',
    null,
    () => {
      showControl(anchor, 'about');
      menu.setAttribute('aria-label', '权限说明');
      const back = button(
        '返回权限设置',
        'back',
        () => {
          closeMenu();
          readMenu();
        },
        'list-head',
      );
      back.appendChild(node('span', '', '权限说明'));
      menu.append(
        back,
        node(
          'div',
          'permission-info',
          '命令只在 Linux 执行。完全访问可读写项目外的文件并访问网络。新建或重连后恢复请求批准。切换权限不会终止已启动的进程。',
        ),
      );
      positionMenu(anchor);
      back.focus();
    },
    'learn',
  );
  more.textContent = '权限说明';
  head.append(node('span', '', '执行权限'), more);
  menu.appendChild(head);
  for (const [key, title, detail] of [
    ['ask', '请求批准', '写入和一般命令需确认'],
    ['full', '完全访问', '以远端账号执行，不逐项询问'],
  ]) {
    const checked = (state.permission || 'ask') === key;
    const b = button(
      title,
      null,
      () => {
        closeMenu();
        if (!checked) post('permission', { mode: key });
        anchor.focus();
      },
      'approval-option',
    );
    b.dataset.mode = key;
    b.setAttribute('role', 'menuitemradio');
    b.setAttribute('aria-checked', String(checked));
    b.setAttribute('aria-description', detail);
    const copy = node('span', 'option-copy');
    copy.append(node('span', 'option-title', title), node('span', 'option-detail', detail));
    b.appendChild(copy);
    if (checked) b.appendChild(icon('check'));
    menu.appendChild(b);
  }
  positionMenu(anchor);
  menu.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
}

function advancedMenu() {
  const focus = document.activeElement?.id;
  showControl($('settings'), 'advanced');
  menu.setAttribute('aria-label', '推理设置');
  const back = button(
    '返回设置',
    'back',
    () => {
      returnSettings('advanced');
    },
    'list-head',
  );
  back.appendChild(node('span', '', '推理设置'));
  menu.append(back, node('div', 'line'));
  const rows = [
    ['max', '显示 Max', '在支持的模型上显示 Max 推理强度，可能增加用量。'],
    [
      'persistent',
      '显示持续模式',
      '在支持的模型上显示 Persistent 按钮。开启后持续执行，可能增加用量。',
    ],
    ['idleTimeout', '无进展 15 分钟后停止', '仅适用于普通轮次，计时从最近一次进展开始。'],
  ];
  for (const [key, title, hint] of rows) {
    const idle = key === 'idleTimeout';
    if (idle) menu.appendChild(node('div', 'line'));
    const on = idle ? state.idleTimeout === true : state.extras?.[key] === true;
    const toggle = () =>
      idle ? post('idleTimeout', { enabled: !on }) : post('extra', { key, enabled: !on });
    const b = button(title, null, toggle, 'option-row');
    b.setAttribute('role', 'switch');
    b.setAttribute('aria-checked', String(on));
    b.setAttribute('aria-description', hint);
    b.id = 'show-' + key;
    b.disabled = busy();
    const label = node('span', 'option-text');
    b.title = hint;
    label.textContent = title;
    b.append(label, node('span', 'switch-track'));
    menu.appendChild(b);
  }
  positionMenu($('settings'));
  (focus?.startsWith('show-') ? $(focus) : $('show-max'))?.focus({ preventScroll: true });
}
function preferenceMenu(key) {
  const title = key === 'enter' ? '发送快捷键' : '运行中追问';
  const opts = key === 'enter' ? keys : modes;
  const anchor = $('settings');
  showControl(anchor, key, 'menu');
  menu.setAttribute('aria-label', title);
  const back = button('返回设置', 'back', () => returnSettings(key), 'list-head');
  back.appendChild(node('span', '', title));
  menu.append(back, node('div', 'line'));
  let selected;
  for (const [value, label] of Object.entries(opts)) {
    const checked = pref(key) === value;
    const b = button(
      label,
      null,
      () => {
        closeMenu();
        if (!checked) post('pref', { key, value });
        anchor.focus({ preventScroll: true });
      },
      'model-option',
    );
    b.setAttribute('role', 'menuitemradio');
    b.setAttribute('aria-checked', String(checked));
    b.appendChild(node('span', 'clip', label));
    if (checked) {
      selected = b;
      b.appendChild(icon('check'));
    }
    menu.appendChild(b);
  }
  positionMenu(anchor);
  (selected || back).focus({ preventScroll: true });
}
function returnSettings(name) {
  closeMenu();
  settingsMenu();
  menu.querySelector('[data-submenu="' + name + '"]')?.focus();
}
function settingsMenu() {
  const anchor = $('settings');
  const loggedIn = state.plan !== 'offline';
  popup(anchor, [
    [
      '项目规则',
      () => post('editRules'),
      'file',
      false,
      false,
      state.rules?.version ? 'v' + state.rules.version : '',
    ],
    ['上下文窗口', usageMenu, 'windowSize', false, false, sizeLabel(state.window), 'context'],
    ['推理设置', advancedMenu, 'sliders', false, busy(), null, 'advanced'],
    '-',
    [
      '发送快捷键',
      () => preferenceMenu('enter'),
      'enter',
      false,
      false,
      keys[pref('enter')],
      'enter',
    ],
    [
      '运行中追问',
      () => preferenceMenu('follow'),
      'queue',
      false,
      false,
      modes[pref('follow')],
      'follow',
    ],
    [
      '紧凑布局',
      () => post('density', { value: state.density === 'compact' ? 'standard' : 'compact' }),
      'compact',
      state.density === 'compact',
    ],
    '-',
    ['检查连接', () => post('check'), 'laptop', false, busy()],
    ['管理服务器', () => post('servers'), 'terminal', false, busy()],
    '-',
    loggedIn
      ? ['核对点数限制', () => post('checkPlan'), 'shield', false, busy()]
      : ['Continue with ChatGPT', () => post('login'), 'user', false, busy() || state.signing],
    ['管理 ChatGPT 用量', () => post('usage'), 'external'],
    loggedIn
      ? ['退出登录', () => post('logout'), 'logout', false, busy()]
      : [
          '使用其他账号登录',
          () => post('login', { fresh: true }),
          'login',
          false,
          busy() || state.signing,
        ],
  ]);
  if (menuAt === anchor) {
    menu.dataset.control = 'settings';
    positionMenu(anchor);
  }
}
function usageMenu() {
  contextMenu();
}
let historyTab = 'recent',
  listSignature = '',
  editingId;
const orderedThreads = () =>
  [...(state.threads || [])].sort((a, b) => (b.updated || 0) - (a.updated || 0));
const threadName = (t) => t?.title?.trim() || '新对话';
function tabAction(tab) {
  historyTab = tab;
  $('threads').scrollTop = 0;
  closeMenu();
  listThreads();
}
function openHistory(on, tab = 'recent') {
  if (on) rememberPosition();
  const wasOpen = historyOpen;
  historyOpen = on;
  liveUI.visibility();
  document.body.dataset.history = on ? 'yes' : 'no';
  closeMenu();
  show('history', on);
  show('main', !on);
  show('footer', !on);
  show('rename', false);
  const back = $('back');
  back.title = on ? '返回当前对话' : '对话历史';
  back.setAttribute('aria-label', back.title);
  back.setAttribute('aria-expanded', String(on));
  back.replaceChildren(icon(on ? 'back' : 'sidebar'));
  text('heading', on ? '对话历史' : state.title || '对话');
  $('thread').title = on ? '返回当前对话' : (state.title ? state.title + ' · ' : '') + '对话历史';
  $('thread').setAttribute('aria-label', $('thread').title);
  if (on) {
    $('filter').value = '';
    tabAction(tab);
    $('filter').focus();
  } else {
    input.lastGeometry = null;
    syncInput();
    if (wasOpen) restorePosition(state.id);
    else updateBottom();
  }
}
function goToThread(t) {
  rememberComposer();
  openHistory(false);
  if (t.id !== state.id || t.archived) post('switch', { id: t.id });
  else if (!state.approval) input.focus();
}
function renameThread(t) {
  editingId = t.id;
  show('rename', true);
  $('name').value = t.title || '';
  $('name').focus();
  $('name').select();
}
function threadActions(t, anchor) {
  const id = t.id,
    locked = hasRun(t);
  return [
    [
      t.pinned ? '取消置顶' : '置顶',
      () => post('pin', { id, value: !t.pinned }),
      t.pinned ? 'unpin' : 'pin',
    ],
    ['重命名', () => renameThread(t), 'new'],
    [
      t.archived ? '取消归档' : '归档',
      () => {
        rememberComposer();
        post('archive', { id, value: !t.archived });
      },
      t.archived ? 'restore' : 'archive',
      false,
      locked,
    ],
    [
      '删除对话…',
      () =>
        popup(
          anchor,
          [
            '永久删除「' + threadName(t) + '」？',
            '这会删除本地会话记录与草稿，无法撤销。',
            ['取消', () => {}, 'back'],
            [
              '确认删除',
              () => {
                const current = state.threads?.find((x) => x.id === id);
                if (!current || hasRun(current)) return;
                if (id === state.id) {
                  clearTimeout(draftTimer);
                  draftDirty = false;
                }
                post('forget', { id });
              },
              'trash',
            ],
          ],
          true,
        ),
      'trash',
      false,
      locked,
    ],
  ];
}
function threadStatus(t) {
  if (t.approval) return ['attention', '等待批准'];
  if (t.saveIssue) return ['failed', '保存待处理'];
  if (t.phase === 'running') return ['running', '执行中'];
  if (t.waiting) return ['running', '等待空位'];
  if (t.phase === 'connecting') return ['running', '连接中'];
  if (t.phase === 'error') return ['failed', '连接中断'];
  if (t.unread) return ['unread', '有新回复'];
  if (t.hasDraft || t.phase === 'draft') return ['draft', '草稿'];
  return ['', ''];
}
function drawHandoff() {
  const rest = (state.threads || []).filter((t) => t.id !== state.id && (hasRun(t) || t.unread));
  const target =
    rest.find((t) => t.approval) || rest.find((t) => t.saveIssue) || rest.find(hasRun) || rest[0];
  show('handoff', !!target);
  $('back').dataset.alert = rest.some((t) => t.approval)
    ? 'approval'
    : rest.some((t) => t.unread)
      ? 'unread'
      : '';
  if (!target) return;
  const [tone, label] = threadStatus(target);
  $('handoff').dataset.tone = tone;
  $('handoff').title = '切换到「' + threadName(target) + '」';
  $('handoff').onclick = () => goToThread(target);
  text('handoffStatus', label);
  text('handoffTitle', threadName(target));
  text('handoffCount', rest.length > 1 ? '+' + (rest.length - 1) : '');
}
function dayLabel(ts) {
  if (!Number.isFinite(ts)) return '更早';
  const day = new Date(ts),
    today = new Date(),
    stamp = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const elapsed = (stamp(today) - stamp(day)) / 86400000;
  return elapsed <= 0
    ? '今天'
    : elapsed === 1
      ? '昨天'
      : elapsed < 7
        ? '过去 7 天'
        : elapsed < 30
          ? '过去 30 天'
          : '更早';
}
function threadRow(t) {
  const row = node('div', 'threadRow' + (state.id === t.id ? ' current' : ''));
  const title = threadName(t);
  const select = button(title, null, () => goToThread(t), 'selectThread');
  select.dataset.id = t.id;
  if (state.id === t.id) select.setAttribute('aria-current', 'true');
  const [tone, label] = threadStatus(t);
  const name = node('span', 'rowName');
  const details = node('span', 'rowDetails');
  const project = basename(t.project);
  if (t.pinned) name.appendChild(icon('pin'));
  if (tone && tone !== 'draft') name.appendChild(node('span', 'mark ' + tone));
  name.appendChild(node('span', 'clip', title));
  if (label) details.appendChild(node('span', 'rowStatus ' + tone, label));
  const summary = typeof t.preview === 'string' ? t.preview.replace(/\s+/g, ' ').trim() : '';
  const hint = summary && summary !== title ? summary : project;
  details.appendChild(node('span', 'clip', hint));
  select.title = title + '\n' + (t.project || '') + (t.archived ? '\n打开时将取消归档' : '');
  select.setAttribute('aria-label', [title, label].filter(Boolean).join('，'));
  select.append(name, details);
  const stamp = Number.isFinite(t.updated) ? new Date(t.updated) : null;
  const short = stamp?.toLocaleString(
    'zh-CN',
    dayLabel(t.updated) === '今天'
      ? { hour: '2-digit', minute: '2-digit' }
      : { month: 'numeric', day: 'numeric' },
  );
  const when = node('time', '', short || '');
  if (stamp) when.title = stamp.toLocaleString('zh-CN');
  const actions = button(
    '对话操作 · ' + title,
    'more',
    () => popup(actions, threadActions(t, actions)),
    'threadActions',
  );
  actions.dataset.id = t.id;
  actions.setAttribute('aria-haspopup', 'menu');
  row.append(select, when, actions);
  return row;
}
function listThreads() {
  const target = $('threads'),
    filter = $('filter').value.trim().toLowerCase();
  const stamp = JSON.stringify([state.id, historyTab, filter, state.threads, state.historyLoading]);
  if (stamp === listSignature) return;
  listSignature = stamp;
  const entries = orderedThreads();
  const active = entries.filter(hasRun);
  text('activeCount', active.length ? String(active.length) : '');
  for (const k of ['recent', 'active', 'archived'])
    $(k + 'Tab').setAttribute('aria-pressed', String(k === historyTab));
  const groups = new Map();
  for (const t of entries) {
    if (historyTab === 'active' && !hasRun(t)) continue;
    if (historyTab === 'archived' && !t.archived) continue;
    if (historyTab === 'recent' && !filter && t.archived) continue;
    if (
      filter &&
      ![t.title, t.preview, t.project, typeof t.match === 'string' ? t.match : '']
        .join(' ')
        .toLowerCase()
        .includes(filter)
    )
      continue;
    const bucket = t.archived
      ? '已归档'
      : hasRun(t)
        ? '当前任务'
        : t.pinned
          ? '已置顶'
          : dayLabel(t.updated);
    if (!groups.has(bucket)) groups.set(bucket, []);
    groups.get(bucket).push(t);
  }
  const rows = [];
  for (const label of [
    '当前任务',
    '已置顶',
    '今天',
    '昨天',
    '过去 7 天',
    '过去 30 天',
    '更早',
    '已归档',
  ]) {
    const threads = groups.get(label);
    if (!threads) continue;
    if (label === '当前任务') threads.sort((a, b) => Number(!!b.approval) - Number(!!a.approval));
    rows.push(node('div', 'section', label), ...threads.map(threadRow));
  }
  if (!rows.length) {
    const empty = node('div', 'historyEmpty');
    const label = state.historyLoading
      ? '正在读取历史对话…'
      : filter
        ? '没有匹配的对话'
        : historyTab === 'active'
          ? '没有进行中的任务'
          : historyTab === 'archived'
            ? '还没有归档对话'
            : '还没有历史对话';
    empty.append(
      icon(filter ? 'search' : historyTab === 'archived' ? 'archive' : 'history'),
      node('span', '', label),
    );
    if (!filter && !state.historyLoading) {
      const start = button('新对话', 'plus', newChat);
      start.appendChild(node('span', '', '新对话'));
      empty.appendChild(start);
    }
    rows.push(empty);
  }
  const focus = document.activeElement,
    focused = focus?.dataset?.id;
  const scroll = target.scrollTop;
  target.replaceChildren(...rows);
  target.scrollTop = scroll;
  if (focused) {
    const next = [...target.querySelectorAll('button')].find(
      (el) => el.dataset.id === focused && el.className === focus.className,
    );
    (next || $('filter')).focus({ preventScroll: true });
  }
}
function disconnect() {
  popup(
    $('more'),
    [
      '仅断开当前对话，之后可从历史中继续。',
      ['取消', () => {}, 'back'],
      [
        '断开连接',
        () => {
          rememberComposer();
          post('stop');
        },
        'logout',
        false,
        busy(),
      ],
    ],
    true,
  );
}
function moreMenu() {
  const current = state.threads?.find((t) => t.id === state.id);
  popup($('more'), [
    ['新对话', newChat, 'plus'],
    ['对话历史', () => openHistory(true), 'history'],
    ...(current ? ['-', ...threadActions(current, $('more'))] : []),
    '-',
    [
      '复制可见对话',
      async () => {
        try {
          await navigator.clipboard.writeText(
            state.items
              .filter((i) => ['user', 'assistant'].includes(i.kind))
              .map((i) => (i.kind === 'user' ? '我' : 'TunnelCodex') + '\n' + i.text)
              .join('\n\n'),
          );
          notice('已复制对话');
        } catch {
          notice('请选中文本复制');
        }
      },
      'copy',
      false,
      !state.items.length,
    ],
    ['当前工作区', () => projectMenu($('thread')), 'folder'],
    '-',
    offline() || deferredThread()
      ? ['连接 TunnelCodex', () => post('connect'), 'laptop', false, busy()]
      : ['断开当前对话', disconnect, 'logout', false, busy()],
  ]);
}
function newChat() {
  if (!$('rulesPanel').hidden || state.resizing) return;
  rememberComposer();
  openHistory(false);
  if (!input.value && !images.length && state.phase === 'draft') post('new', { reuseBlank: true });
  else post('new');
  input.focus();
}
function drawAttachments() {
  const area = $('attachments');
  area.replaceChildren();
  for (const ref of state.refs || []) {
    const chip = node('div', 'chip');
    chip.title = ref.path;
    chip.append(
      icon('file'),
      node('span', '', ref.label),
      button('移除 ' + ref.label, 'close', () => post('unref', { id: ref.id })),
    );
    area.appendChild(chip);
  }
  images.forEach((url, i) => {
    const chip = node('div', 'chip'),
      img = node('img');
    img.src = url;
    img.alt = '图片 ' + (i + 1);
    chip.append(
      img,
      button('移除图片', 'close', () => {
        images.splice(i, 1);
        drawAttachments();
        syncInput();
      }),
    );
    area.appendChild(chip);
  });
  show('attachments', area.children.length > 0);
}
async function addImages(list) {
  const origin = state.id;
  for (const file of list) {
    if (
      images.length >= 4 ||
      !/^image\/(png|jpeg|webp)$/.test(file.type) ||
      file.size > 5900000 ||
      images.reduce((s, u) => s + u.length, 0) + file.size * 1.34 > 11999000
    ) {
      notice('最多 4 张 PNG、JPEG 或 WebP，单张小于 5.9 MB，总计 9 MB。');
      break;
    }
    try {
      const url = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = reject;
        r.readAsDataURL(file);
      });
      if (origin !== state.id) return;
      images.push(url);
    } catch {
      notice('无法读取图片');
    }
  }
  drawAttachments();
  syncInput();
  input.focus();
}
function drawQueue() {
  const area = $('queue');
  area.replaceChildren();
  for (const q of [...(state.held || []), ...(state.queue || [])]) {
    const chip = node('div', 'chip');
    chip.title = q.held ? '未发送，仅保留在当前窗口。恢复连接后可手动发送。' + q.text : q.text;
    chip.append(icon('queue'), node('span', '', q.held ? '已暂停 · ' + q.text : q.text));
    if (ready() && !state.stale)
      chip.appendChild(button('现在发送', 'send', () => post('runQueued', { id: q.id })));
    chip.appendChild(button('移出队列', 'close', () => post('cancelQueued', { id: q.id })));
    area.appendChild(chip);
  }
  show('queue', area.children.length > 0);
}
function isStreaming(item, s) {
  return (
    s.phase === 'running' && !item.complete && (!s.started || !item.time || item.time === s.started)
  );
}
function drawItem(item) {
  if (item.kind === 'work') return drawWork(item);
  if (item.kind === 'plan') return liveUI.historyPlan(item);
  const div = node('div', item.kind + (item.warning ? ' warning' : ''));
  if (item.kind === 'assistant') {
    const note = item.phase === 'commentary';
    if (note) {
      div.className = 'assistant commentary';
      div.setAttribute('role', 'note');
      div.setAttribute('aria-label', '进度说明');
    }
    if (isStreaming(item, state)) div.appendChild(node('div', 'streamText', item.text));
    else {
      formatted(div, item.text, note ? undefined : item);
      if (!note) div.appendChild(copyControl(item.text, '复制回复'));
    }
  } else if (item.kind === 'tool') div.appendChild(receipt(item));
  else if (item.kind === 'user') {
    const b = node('div', 'bubble', item.text);
    if (item.attachments?.length)
      div.appendChild(node('div', 'attachments-label', item.attachments.join(' · ')));
    const revise = button(
      '重新编辑消息',
      'new',
      () => {
        input.value = item.text;
        input.focus();
        inputChanged();
      },
      'revise',
    );
    b.appendChild(revise);
    div.appendChild(b);
  } else div.textContent = item.text;
  return div;
}
function progress() {
  const target = $('activity');
  const showStatus =
    state.activity &&
    !state.terminals?.length &&
    !state.newer &&
    !state.approval &&
    !state.items?.some((i) => i.live) &&
    !(
      state.items?.at(-1)?.kind === 'assistant' &&
      isStreaming(state.items.at(-1), state) &&
      state.items.at(-1).text
    );
  const next = showStatus ? state.activity : '';
  if (target.dataset.caption !== next) {
    target.dataset.caption = next;
    target.replaceChildren(...(next ? [node('span', 'activeLabel', next)] : []));
  }
}
function applyFonts(fonts) {
  const style = document.documentElement?.style;
  if (!style) return;
  for (const [name, key] of [
    ['--chat-font-size', 'chat'],
    ['--chat-code-font-size', 'code'],
  ]) {
    const value = fonts?.[key];
    if (Number.isFinite(value) && value >= 6 && value <= 100) style.setProperty(name, value + 'px');
    else style.removeProperty(name);
  }
}
function reconcileMessages(s, previous, same, keep = 0) {
  const messages = $('messages');
  let oldItems = same ? previous.items || [] : [];
  if (!same) messages.replaceChildren();
  if (oldItems.length && oldItems[0].id && oldItems[0].id !== s.items[0]?.id) {
    const skip = s.items.findIndex((i) => i.id === oldItems[0].id);
    if (skip > 0) {
      const start = document.createDocumentFragment();
      for (const item of s.items.slice(0, skip)) start.appendChild(drawItem(item));
      messages.prepend(start);
      oldItems = s.items.slice(0, skip).concat(oldItems);
    } else if (s.items[0]?.id) {
      const drop = oldItems.findIndex((i) => i.id === s.items[0].id);
      if (drop > 0) {
        for (let i = 0; i < drop; i++) messages.firstElementChild?.remove();
        oldItems = oldItems.slice(drop);
      }
    }
  }
  const first = same && s.phase === previous.phase && s.started === previous.started ? keep : 0;
  for (let i = first; i < s.items.length; i++) {
    const item = s.items[i],
      last = oldItems[i],
      old = messages.children[i];
    if (old && last && item.id === last.id && item.kind === last.kind) {
      if (item.kind === 'work') {
        if (last !== item) updateWork(old, item);
        continue;
      }
      if (
        item.phase === last.phase &&
        item.complete === last.complete &&
        item.revision === last.revision
      ) {
        const live = item.kind === 'assistant' && isStreaming(item, s);
        const wasLive = item.kind === 'assistant' && isStreaming(last, previous);
        if (item.text === last.text && live === wasLive) continue;
        if (live && wasLive && item.text.startsWith(last.text)) {
          const tail = old.querySelector('.streamText');
          if (tail) {
            updateStream(old, tail, item.text);
            continue;
          }
        }
      }
    }
    const div = drawItem(item);
    if (
      same &&
      item.kind === 'assistant' &&
      item.phase !== 'commentary' &&
      item.complete &&
      !last?.complete &&
      s.phase !== 'history'
    )
      div.classList.toggle('answerEnter', true);
    if (old) old.replaceWith(div);
    else messages.appendChild(div);
  }
  while (messages.children.length > s.items.length) messages.lastChild.remove();
}
function render(s, keep = 0) {
  if (dirtyItem) flushStream();
  const previous = state,
    newContext = s.contextId !== previous.contextId,
    same = !newContext && s.id === previous.id && s.project === previous.project,
    anchor = same ? viewport.capture() : null;
  if (s.fonts?.chat !== previous.fonts?.chat || s.fonts?.code !== previous.fonts?.code)
    applyFonts(s.fonts);
  if (!same) {
    inlinePreviews.clear();
    closeMenu();
    const sameProject = !newContext && !!previous.project && previous.project === s.project;
    const startup =
      !previous.id && s.id && sameProject && (s.phase === 'draft' || s.phase === 'connecting');
    if (previous.id && s.id && sameProject) {
      rememberComposer();
      afterConnect = false;
    } else if (!startup) {
      drafts.clear();
      readingPositions.clear();
      pendingSends.clear();
      clearActivityCache();
      afterConnect = false;
    }
    if (startup && pendingSends.has(undefined)) {
      pendingSends.set(s.id, pendingSends.get(undefined));
      pendingSends.delete(undefined);
    }
    if (!startup || (!input.value && !images.length)) {
      const d = drafts.get(s.id);
      clearTimeout(draftTimer);
      draftDirty = false;
      input.value = d?.value ?? s.draft ?? '';
      images = d?.images || [];
    }
    if (historyOpen) openHistory(false);
    show('rename', false);
  }
  state = s;
  renderSetup(s);
  if (draftDirty && !previous.id && s.id) flushDraft();
  if (Array.isArray(s.threads) && !s.historyLoading && (drafts.size || pendingSends.size)) {
    const keys = new Set(s.threads.map((t) => t.id));
    keys.add(s.id);
    for (const id of drafts.keys()) if (!keys.has(id)) drafts.delete(id);
    for (const id of pendingSends.keys()) if (!keys.has(id)) pendingSends.delete(id);
    for (const id of readingPositions.keys()) if (!keys.has(id)) readingPositions.delete(id);
  }
  drawHandoff();
  show('historyError', !!s.historyError);
  if (s.historyError) text('historyMessage', s.historyError);

  if (newContext || (s.project !== previous.project && previous.project)) discardEditor();
  if (s.approval && !$('rulesPanel').hidden && $('saveRules').disabled && !saving) discardEditor();
  document.body.dataset.density = s.density || 'standard';
  show('earlier', !!s.older);
  text('earlier', '查看更早的对话');
  $('earlier').disabled = !s.older;
  show('ruleAlert', !!s.stale || !!s.rules?.error);
  text(
    'ruleAlert',
    s.rules?.error ||
      (s.phase === 'running'
        ? '规则更新，本轮继续使用 v' + s.threadVersion + '，待发队列暂停。'
        : '规则已更新，下一次发送将新建对话，不带旧历史。'),
  );
  document.body.dataset.phase = s.phase;
  if (historyOpen) listThreads();
  if (
    !same ||
    (!historyOpen && s.phase !== previous.phase) ||
    s.resizing !== previous.resizing ||
    (menuAt === $('usage') && previous.model !== s.model)
  )
    closeMenu();
  if (s.approval && (!same || s.approval.id !== previous.approval?.id)) {
    if (!historyOpen) closeMenu();
    approval(s.approval);
  }
  const mode = s.permission === 'full' ? '完全访问' : '请求批准';
  const name = basename(s.project);
  text('folder', name);
  text('heading', historyOpen ? '对话历史' : s.title || '对话');
  const status = s.setup?.pending
    ? '检查中…'
    : s.resizing
      ? '调整窗口…'
      : s.waiting
        ? '等待执行器'
        : s.phase === 'connecting'
          ? '连接中…'
          : s.phase === 'error'
            ? '已断开'
            : s.phase === 'history' && s.sleeping
              ? '已暂停'
              : '';
  text('state', status || 'Mac → Linux');
  $('local').dataset.status = status ? 'active' : 'idle';
  text('mode', mode);
  $('permission').title =
    (['history', 'draft', 'error'].includes(s.phase) ? '下次连接 · ' : '权限 · ') + mode;
  $('permission').setAttribute('aria-label', '权限 · ' + mode);
  $('permission').dataset.level = s.permission || 'ask';
  $('projectBtn').title = s.project || '当前工作区';
  $('local').title = 'Mac → ' + (s.host || s.setup?.host || 'Linux');
  $('local').setAttribute(
    'aria-label',
    [status, $('local').title, '连接详情'].filter(Boolean).join(' · '),
  );
  $('projectBtn').setAttribute('aria-label', '当前项目 · ' + name);
  text('ruleScope', [s.setup?.host, s.project].filter(Boolean).join(' · '));
  show('planUsage', !!s.enabled && ['pending', 'confirmed'].includes(s.plan) && !s.approval);
  $('thread').title = historyOpen ? '返回当前对话' : (s.title ? s.title + ' · ' : '') + '对话历史';
  $('thread').setAttribute('aria-label', $('thread').title);
  const selected = s.models.find((m) => m.id === s.model);
  const needsCatalog = !s.models.length && (offline() || deferredThread());
  text('modelName', needsCatalog ? '选择模型' : selected?.label || s.model || '选择模型');
  const effortLabel = s.persistent ? '∞ Persistent' : labels[s.effort] || s.effort;
  text('effort', needsCatalog || !selected ? '' : effortLabel);
  $('model').title = selected
    ? (selected.label || s.model) + ' ' + (effortLabel || '')
    : s.models.length
      ? '模型和推理强度'
      : '连接后选择模型和推理强度，不发送消息';
  $('model').setAttribute('aria-label', $('model').title);
  const ratio = s.usage?.modelContextWindow
    ? Math.min(
        100,
        Math.round((100 * (s.usage.last?.totalTokens || 0)) / s.usage.modelContextWindow),
      )
    : 0;
  $('used').setAttribute('stroke-dasharray', ratio + ' 100');
  $('usage').title = ratio ? '上下文已使用 ' + ratio + '%' : '上下文用量';
  $('usage').setAttribute('aria-label', $('usage').title);
  const error = s.phase === 'error';
  const startupError = error && s.items.every((x) => x.kind === 'error');
  const intro = !s.items.length || startupError;
  const signIn = s.plan === 'offline';
  const hasPlan = s.plan === 'confirmed';
  const joining = s.phase === 'connecting' || s.historyLoading;
  show('intro', intro);
  show('messages', !startupError);
  show('retryConnection', error && !intro && !busy());
  show('welcomeMark', !joining);
  show('quick', intro && !busy() && !error && !joining && !s.signing && hasPlan);
  show(
    'connect',
    !!s.signing || ((offline() || (deferredThread() && !hasPlan)) && !busy() && !s.historyLoading),
  );
  text(
    'welcome',
    error
      ? '连接中断'
      : s.signing
        ? '在浏览器中登录'
        : s.historyLoading
          ? '加载对话…'
          : joining
            ? '连接中…'
            : s.plan === 'pending'
              ? '确认套餐用量'
              : 'TunnelCodex',
  );
  const extra = startupError ? s.items.at(-1)?.text : '';
  show('help', !!extra);
  text('help', extra);
  text(
    'connect',
    s.signing
      ? '取消登录'
      : signIn
        ? 'Continue with ChatGPT'
        : s.plan === 'pending'
          ? '核对用量并连接'
          : error
            ? '重新连接'
            : '连接项目',
  );
  $('connect').disabled = !!s.setup?.pending;
  $('new').disabled = !!s.resizing;
  $('projectBtn').disabled = !!busy();
  $('model').disabled = !!busy();
  $('permission').disabled = !!busy();
  show('pending', !!s.approval);
  show('bar', !s.approval);
  show('composer', !s.approval);
  reconcileMessages(s, previous, same, keep);
  liveUI.sync(s, previous);
  if (!same || JSON.stringify(previous.refs) !== JSON.stringify(s.refs)) drawAttachments();
  if (
    !same ||
    previous.phase !== s.phase ||
    previous.applying !== s.applying ||
    previous.stale !== s.stale ||
    previous.staging !== s.staging ||
    JSON.stringify(previous.held) !== JSON.stringify(s.held) ||
    JSON.stringify(previous.queue) !== JSON.stringify(s.queue)
  )
    drawQueue();
  progress();
  syncInput();
  if (!same) restorePosition(s.id);
  else if (!historyOpen) viewport.restore(previous.newer && !s.newer ? null : anchor);
  updateBottom();
  if (
    (ready() || deferredThread()) &&
    !s.approval &&
    (!same || previous.phase === 'connecting') &&
    !historyOpen &&
    $('rulesPanel').hidden
  )
    input.focus();
  if (s.phase === 'error' || s.phase === 'offline') afterConnect = false;
  if (
    menu.dataset.control === 'advanced' &&
    (previous.idleTimeout !== s.idleTimeout ||
      JSON.stringify(previous.extras) !== JSON.stringify(s.extras))
  )
    advancedMenu();
  if (modelReady() && menu.dataset.control === 'effort' && s.persistent !== previous.persistent) {
    modelMenu(true);
    $('persistent')?.focus({ preventScroll: true });
  }
  if (modelReady() && (afterConnect || (menu.dataset.awaitModel === s.model && !!s.model))) {
    afterConnect = false;
    delete menu.dataset.awaitModel;
    modelMenu(true);
  }
}
function updateBottom() {
  const visible = !historyOpen && viewport.distance() > 40;
  if (!visible && document.activeElement === $('bottom') && !historyOpen)
    main.focus({ preventScroll: true });
  show('bottom', visible);
}
function syncInput() {
  const running = state.phase === 'running',
    has = !!(input.value.trim() || state.refs?.length || images.length);
  const geometry = input.clientWidth + '/' + state.fonts?.chat + '/' + input.value;
  if (input.lastGeometry !== geometry) {
    input.lastGeometry = geometry;
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 230) + 'px';
  }
  input.placeholder = running
    ? '补充要求…'
    : state.phase === 'error'
      ? '重新连接并发送…'
      : state.items?.length
        ? '继续对话…'
        : '输入任务…';
  $('send').disabled =
    !has ||
    !!state.setup?.pending ||
    !!state.historyLoading ||
    !!state.approval ||
    state.compacting ||
    !!state.rules?.error ||
    (state.stale && running) ||
    !!state.staging ||
    !!state.resizing ||
    pendingSends.has(state.id) ||
    !!state.applying ||
    state.phase === 'connecting';
  const title = running ? modes[liveUI.steer() ? 'steer' : pref('follow')] : '发送';
  $('send').title = running ? title + ' · ⌘⇧Enter 切换排队与即时补充' : title;
  $('send').setAttribute('aria-label', title);
  show('send', !state.waiting && !state.staging && (!running || has));
  show('interrupt', running || !!state.waiting || !!state.staging);
  $('interrupt').title = state.waiting || state.staging ? '取消等待，保留草稿' : '停止生成';
  $('interrupt').setAttribute('aria-label', $('interrupt').title);
  $('interrupt').disabled = !!state.applying;
}
function send(opposite = false) {
  if ($('send').disabled) return;
  const steering = liveUI.steer();
  const mode = steering
    ? 'steer'
    : opposite
      ? pref('follow') === 'queue'
        ? 'steer'
        : 'queue'
      : pref('follow');
  if (state.phase === 'running' && mode !== 'queue' && !state.canSteer) {
    notice('当前轮次暂时只能排队。');
    return;
  }
  const clientId =
    crypto.randomUUID?.() ||
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) =>
      v.toString(16).padStart(2, '0'),
    ).join('');
  flushDraft();
  pendingSends.set(state.id, { clientId, value: input.value, images: [...images] });
  post('ask', {
    clientId,
    text: input.value,
    mode,
    images: [...images],
    ...(steering ? { expectedTurn: state.turn } : {}),
  });
  if (steering) liveUI.clearSteer();
  syncInput();
  openHistory(false);
}
function plusMenu() {
  popup($('plus'), [
    ['添加文件…', () => post('attach', { kind: 'file' }), 'folder'],
    ['当前文件或选区', () => post('attach', { kind: 'editor' }), 'file'],
    ['添加图片…', () => $('photos').click(), 'photo'],
    '-',
    ['查看项目状态', () => fill('只读检查当前项目的工作树，概述未提交的更改。'), 'terminal'],
    ['分析错误日志', () => fill('查找该项目最近的错误日志，按原因汇总异常。'), 'chart'],
  ]);
}
function fill(prompt) {
  input.value = prompt;
  input.focus();
  inputChanged();
}
function renderSetup(s) {
  const setup = s.setup || {};
  const showSetup = s.enabled === false && !!s.setup;
  document.body.dataset.onboarding = String(showSetup);
  show('setupScreen', showSetup);
  if (!showSetup) return;
  const present = !!setup.tunnel;
  text('tunnelName', setup.tunnel || 'Linux');
  text('tunnelPath', s.project || '未打开远端项目');
  $('tunnelName').title = setup.tunnel || 'Linux';
  $('tunnelPath').title = s.project || '';
  text(
    'setupHeading',
    !present
      ? '打开远端项目'
      : setup.missingCLI
        ? '安装 Mac 版 Codex'
        : setup.missing
          ? '安装远端执行器'
          : 'TunnelCodex',
  );
  const reason = setup.missing || setup.missingCLI ? '' : setup.issue;
  text('setupError', reason);
  show('setupError', !!reason && !setup.pending);
  $('setupScreen').setAttribute('aria-busy', String(!!setup.pending));
  text(
    'bindServer',
    setup.pending
      ? setup.installing
        ? '安装中…'
        : '检查中…'
      : setup.missing
        ? '安装到当前 Tunnel'
        : '连接项目',
  );
  text('installExecutor', setup.missing ? '重新检查' : '安装执行器');
  $('installExecutor').title = setup.missing
    ? '已安装？重载 VS Code 窗口后重新检查'
    : '安装随附的 Linux 执行器';
  show('bindServer', present && !setup.missingCLI);
  show('installExecutor', present && !setup.missingCLI);
  show('showOfficial', present && !!setup.missingCLI);
  show('retrySetup', present && !!setup.missingCLI);
  for (const id of ['bindServer', 'installExecutor', 'manageServers', 'showOfficial', 'retrySetup'])
    $(id).disabled = !!setup.pending;
}
$('retrySetup').onclick = () => post('setup');
$('retryConnection').onclick = () => post('connect');
$('bindServer').onclick = () => post(state.setup?.missing ? 'installExecutor' : 'setup');
$('installExecutor').onclick = () => post(state.setup?.missing ? 'setup' : 'installExecutor');
$('showOfficial').onclick = () => post('officialExtension');
$('manageServers').onclick = () => post('servers');
$('manageUsage').onclick = () => post('usage');
$('settings').onclick = settingsMenu;
$('permission').onclick = readMenu;
$('usage').onclick = usageMenu;
$('more').onclick = moreMenu;
$('model').onclick = modelMenu;
$('plus').onclick = plusMenu;
$('local').onclick = () =>
  popup($('local'), [
    state.phase === 'history' && ['恢复连接', () => post('connect'), 'history'],
    'Mac → ' + (state.host || state.setup?.host || 'Linux'),
    state.project || '未选择项目',
    '-',
    ['检查连接', () => post('check'), 'laptop', false, busy()],
    ['管理服务器', () => post('servers'), 'terminal', false, busy()],
    ['ChatGPT 用量', () => post('usage'), 'external'],
    '-',
    'TunnelCodex ' + state.version,
  ]);
$('projectBtn').onclick = () => projectMenu($('projectBtn'));
$('thread').onclick = $('back').onclick = () => openHistory(!historyOpen);
$('filter').oninput = () => {
  $('threads').scrollTop = 0;
  listThreads();
};
for (const k of ['recent', 'active', 'archived']) $(k + 'Tab').onclick = () => tabAction(k);
$('history').onkeydown = (e) => {
  if (e.isComposing || menuAt) return;
  const choices = [...$('threads').querySelectorAll('.selectThread')];
  if (!choices.length) return;
  if (e.key === 'Enter' && e.target === $('filter')) {
    e.preventDefault();
    choices[0].click();
    return;
  }
  if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
  e.preventDefault();
  const i = choices.indexOf(document.activeElement);
  if (i === 0 && e.key === 'ArrowUp') $('filter').focus();
  else
    choices[
      i === -1 ? 0 : Math.min(choices.length - 1, i + (e.key === 'ArrowUp' ? -1 : 1))
    ].focus();
};
$('renameCancel').onclick = () => show('rename', false);
$('rename').onsubmit = (e) => {
  e.preventDefault();
  if (!$('name').value.trim()) return;
  post('rename', { id: editingId, title: $('name').value });
  show('rename', false);
};
$('new').onclick = newChat;
$('connect').onclick = () =>
  post(state.signing ? 'cancelLogin' : state.plan === 'offline' ? 'login' : 'connect');
$('send').onclick = () => send();
$('interrupt').onclick = () => post('interrupt');
$('photos').onchange = (e) => {
  addImages(Array.from(e.target.files));
  e.target.value = '';
};
$('bottom').onclick = () => viewport.jump();
for (const id of ['approve', 'reject'])
  $(id).onclick = () => {
    if (!state.approval) return;
    post('approval', { id: state.approval.id, accept: id === 'approve' });
    show('pending', false);
  };
for (const b of document.querySelectorAll('[data-prompt]'))
  b.onclick = () => fill(b.dataset.prompt);
input.oninput = inputChanged;
input.onblur = flushDraft;
window.addEventListener('pagehide', flushDraft);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) flushDraft();
});
input.onpaste = (e) => {
  if (e.clipboardData.files.length) {
    e.preventDefault();
    addImages([...e.clipboardData.files]);
  }
};
input.onkeydown = (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  const cmd = e.ctrlKey || e.metaKey;
  if (
    e.key === '@' &&
    (!input.selectionStart || /\s/.test(input.value[input.selectionStart - 1])) &&
    !cmd
  ) {
    e.preventDefault();
    post('attach', { kind: 'file' });
    return;
  }
  if (e.key !== 'Enter' || e.altKey || (e.shiftKey && !cmd)) return;
  if (
    !cmd &&
    (pref('enter') === 'cmdAlways' ||
      (pref('enter') === 'cmdIfMultiline' && input.value.includes('\n')))
  )
    return;
  e.preventDefault();
  send(cmd && e.shiftKey);
};
document.addEventListener('pointerdown', (e) => {
  if (menuAt && !menu.contains(e.target) && !menuAt.contains(e.target)) closeMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.isComposing || document.body.dataset.onboarding === 'true') return;
  if (!$('rulesPanel').hidden) {
    if (e.key === 'Escape') $('exitRules').click();
    return;
  }
  if (menuAt && e.key === 'Tab') {
    const links = Array.from(menu.querySelectorAll('button:enabled, input:enabled'));
    const edge = e.shiftKey ? links[0] : links.at(-1);
    if (
      !links.length ||
      edge === document.activeElement ||
      !menu.contains(document.activeElement)
    ) {
      e.preventDefault();
      if (menu.getAttribute('role') === 'dialog' && links.length)
        (e.shiftKey ? links.at(-1) : links[0]).focus();
      else closeMenu();
    }
    return;
  }
  if (menuAt && ['reasoning', 'customWindow'].includes(e.target?.id) && e.key !== 'Escape') return;
  if (
    menuAt &&
    ['windowValue', 'windowConfirm'].includes(menu.dataset.control) &&
    ['Escape', 'ArrowLeft'].includes(e.key)
  ) {
    e.preventDefault();
    closeMenu();
    contextMenu();
    return;
  }
  if (
    menuAt &&
    ['enter', 'follow', 'advanced'].includes(menu.dataset.control) &&
    ['ArrowLeft', 'Escape'].includes(e.key)
  ) {
    e.preventDefault();
    returnSettings(menu.dataset.control);
    return;
  }
  if (menuAt && e.key === 'ArrowRight' && e.target.matches('.model-current,[data-submenu]')) {
    e.preventDefault();
    e.target.click();
    return;
  }
  if (menuAt && ['Escape', 'ArrowLeft'].includes(e.key) && menu.dataset.control === 'about') {
    e.preventDefault();
    closeMenu();
    readMenu();
    return;
  }
  if (menuAt && ['Home', 'End'].includes(e.key)) {
    e.preventDefault();
    const items = Array.from(menu.querySelectorAll('button:enabled'));
    items.at(e.key === 'Home' ? 0 : -1)?.focus();
    return;
  }
  if (menuAt && e.key === 'ArrowLeft' && menu.dataset.control === 'models') {
    e.preventDefault();
    modelMenu(true);
    return;
  }
  if (e.key === 'Escape') {
    if (menuAt) {
      const anchor = menuAt;
      if (menu.dataset.control === 'models') {
        modelMenu(true);
      } else {
        closeMenu();
        anchor.focus();
      }
    } else if (!$('rename').hidden) show('rename', false);
    else if (historyOpen) openHistory(false);
  } else if (
    (e.metaKey || e.ctrlKey) &&
    !e.shiftKey &&
    (e.key.toLowerCase() === 'n' || e.code === 'KeyN') &&
    (e.altKey || e.target === input)
  ) {
    e.preventDefault();
    if (!e.repeat) newChat();
  } else if (menuAt && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
    e.preventDefault();
    const items = Array.from(menu.querySelectorAll('button:enabled'));
    if (!items.length) return;
    const i = items.indexOf(document.activeElement);
    items[
      i < 0
        ? e.key === 'ArrowDown'
          ? 0
          : items.length - 1
        : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
    ].focus();
  }
});
window.addEventListener('resize', () => {
  syncInput();
  if (menuAt) positionMenu(menuAt);
  viewport.resize();
  updateBottom();
});
window.addEventListener('message', (e) => {
  const msg = e.data;
  if (['saved', 'saveError', 'editor'].includes(msg?.type) && msg.contextId !== state.contextId)
    return;
  if (msg?.type === 'inlineImage') displayPreview(msg);
  if (msg?.type === 'editor') ruleEditor(msg);
  if (msg?.type === 'saved') {
    discardEditor();
    notice('项目规则 v' + msg.version + ' 已保存');
  }
  if (msg?.type === 'saveError') {
    saving = false;
    stats();
    text('ruleStatus', msg.message);
  }
  if (msg?.type === 'detail') setBody(msg);
  if (msg?.type === 'terminal') liveUI.terminal(msg);
  if (msg?.type === 'patch') liveUI.patch(msg);
  if (msg?.type === 'delta') appendDelta(msg);
  if (msg?.type === 'state' && !(msg.seq < state.seq)) {
    liveUI.accept();
    render(msg);
  }
  if (msg?.type === 'ack') finishSend(msg);
  if (msg?.type === 'newChat') newChat();
  if (msg?.type === 'history' && $('rulesPanel').hidden) openHistory(true);
});
bindPanels();
liveUI.bind();
post('ready', { incremental: 1 });
