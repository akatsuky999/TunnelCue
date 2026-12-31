'use strict';
let versions = [],
  original = '',
  ruleVersion = 0,
  saving = false;
function lockEditor(active) {
  for (const elem of document.querySelectorAll(
    'body>main,body>header,body>footer,#history,#rename,#handoff',
  ))
    elem.inert = active;
}
function discardEditor() {
  lockEditor(false);
  versions = [];
  original = '';
  $('rulesText').value = '';
  $('rulesPreview').replaceChildren();
  $('ruleHistory').replaceChildren();
  show('rulesPanel', false);
  saving = false;
}
function ruleEditor(msg) {
  if (msg.session !== state.id) return;
  if (state.approval) return;
  lockEditor(true);
  closeMenu();
  versions = msg.versions;
  original = versions[0]?.text || '';
  ruleVersion = versions[0]?.version || 0;
  text('ruleMark', ruleVersion ? 'v' + ruleVersion : '首次设置');
  $('ruleHistory').replaceChildren(
    ...versions.map(
      (r) =>
        new Option(
          'v' + r.version + ' · ' + new Date(r.time).toLocaleDateString(),
          String(r.version),
        ),
    ),
  );
  $('ruleHistory').hidden = versions.length < 2;
  $('rulesText').value = original;
  show('rulesPanel', true);
  text('ruleStatus', '');
  changeTab('source');
  $('rulesText').focus();
}
function stats() {
  const value = $('rulesText').value;
  const len = new TextEncoder().encode(value).length;
  text(
    'ruleStats',
    (value ? value.split(/\r?\n/).length - Number(value.endsWith('\n')) : 0) +
      ' 行 · ' +
      len.toLocaleString() +
      ' 字节' +
      (len > 131072 ? ' · 超过 128 KiB' : len > 65536 ? ' · 长规则会增加用量' : ''),
  );
  $('saveRules').disabled =
    !value.trim() || len > 131072 || saving || value === original.replace(/\r\n?/g, '\n');
}
function changeTab(tab) {
  for (const key of ['source', 'preview', 'compare'])
    $(key + 'Tab').setAttribute('aria-pressed', String(key === tab));
  show('rulesText', tab === 'source');
  show('rulesPreview', tab !== 'source');
  const target = $('rulesPreview'),
    value = $('rulesText').value;
  target.replaceChildren();
  if (tab === 'preview') formatted(target, value);
  if (tab === 'compare') {
    const before = original.split(/\r?\n/),
      after = value.split(/\r?\n/);
    let i = 0,
      b = before.length,
      a = after.length;
    while (i < b && i < a && before[i] === after[i]) i++;
    while (b > i && a > i && before[b - 1] === after[a - 1]) {
      b--;
      a--;
    }
    target.append(
      node('p', '', i === b && i === a ? '与当前版本相同' : '更改范围从第 ' + (i + 1) + ' 行开始'),
    );
    if (i < b)
      target.append(
        node(
          'pre',
          'before',
          before
            .slice(i, b)
            .map((x) => '− ' + x)
            .join('\n'),
        ),
      );
    if (i < a)
      target.append(
        node(
          'pre',
          'after',
          after
            .slice(i, a)
            .map((x) => '+ ' + x)
            .join('\n'),
        ),
      );
  }
  stats();
}
function bindPanels() {
  $('earlier').onclick = () => post('older');
  $('ruleAlert').onclick = () => post('editRules');
  for (const key of ['source', 'preview', 'compare']) $(key + 'Tab').onclick = () => changeTab(key);
  $('rulesText').oninput = stats;
  $('ruleHistory').onchange = () => {
    const rev = versions.find((x) => x.version === Number($('ruleHistory').value));
    if (!rev) return;
    $('rulesText').value = rev.text;
    changeTab('compare');
    text('ruleStatus', '保存会生成新版本。');
  };
  $('resetRules').onclick = () => {
    $('rulesText').value = original;
    changeTab('source');
    text('ruleStatus', '');
  };
  $('exitRules').onclick = () => {
    if (!$('saveRules').disabled) {
      text('ruleStatus', '请先保存或放弃更改。');
      return;
    }
    discardEditor();
    input.focus();
  };
  $('saveRules').onclick = () => {
    if (saving || $('saveRules').disabled) return;
    saving = true;
    stats();
    text('ruleStatus', '保存中…');
    post('saveRules', { text: $('rulesText').value, version: ruleVersion });
  };
}
function sizeLabel(n) {
  if (!n) return '跟随模型';
  return n % 1000 ? n.toLocaleString() + ' tokens' : n / 1000 + 'K';
}
function windowAvailable() {
  return (
    !!state.model &&
    !busy() &&
    !state.queue?.length &&
    !state.historyLoading &&
    (modelReady() || (state.phase === 'history' && state.canResize))
  );
}
function canCompact() {
  return (
    windowAvailable() && ready() && !state.stale && state.items?.some((x) => x.kind === 'user')
  );
}
function askCompact() {
  popup(
    $('usage'),
    [
      '压缩上下文？',
      '部分对话将被摘要替代，可能丢失细节并消耗额度。项目规则保留。',
      '-',
      [
        '确认压缩',
        () => {
          if (canCompact()) post('compact');
        },
      ],
      ['取消', usageMenu],
    ],
    true,
  );
}
function windowBack(title, kind) {
  const anchor = $('usage');
  showControl(anchor, kind);
  menu.setAttribute('aria-label', title);
  const back = button(
    '返回上下文窗口',
    'back',
    () => {
      closeMenu();
      contextMenu();
    },
    'list-head',
  );
  back.appendChild(node('span', '', title));
  menu.append(back, node('div', 'line'));
  menu.scrollTop = 0;
  return back;
}
function customWindow() {
  if (!windowAvailable()) return;
  windowBack('自定义窗口', 'windowValue');
  const form = node('div', 'window-form');
  const label = node('label', '', '窗口大小（tokens）');
  label.htmlFor = 'customWindow';
  const field = node('input');
  field.inputMode = 'numeric';
  field.id = 'customWindow';
  field.placeholder = '50,001 – 872,000';
  field.value = String(state.window || state.nextWindow || '');
  field.setAttribute('aria-describedby', 'windowHint');
  const hint = node('div', 'option-hint');
  hint.id = 'windowHint';
  hint.setAttribute('aria-live', 'polite');
  const valid = () => {
    const raw = field.value.trim(),
      n = Number(raw);
    return /^\d+$/.test(raw) && n >= 50001 && n <= 872000;
  };
  const next = button(
    '继续',
    null,
    () => {
      if (valid()) chooseWindow(Number(field.value));
      else field.focus();
    },
    'window-next',
  );
  next.textContent = '继续';
  const validate = () => {
    const error = !!field.value && !valid();
    next.disabled = !valid();
    field.setAttribute('aria-invalid', String(error));
    hint.classList.toggle('invalid', error);
    hint.hidden = !error;
    hint.textContent = error ? '请输入 50,001 到 872,000 之间的整数。' : '';
  };
  field.oninput = validate;
  field.onkeydown = (event) => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      if (!event.repeat && valid()) next.click();
    }
  };
  validate();
  form.append(label, field, hint, next);
  menu.appendChild(form);
  positionMenu($('usage'));
  field.focus({ preventScroll: true });
  field.select();
}
function chooseWindow(value) {
  if (!windowAvailable()) return;
  const model = state.model;
  const back = windowBack('调整为 ' + sizeLabel(value), 'windowConfirm');
  const draft = state.phase === 'draft';
  const capacity = Math.floor(value * 0.95);
  const over = () => value > 0 && state.usage?.last?.totalTokens > capacity;
  const blocked = () => !state.canResize || state.stale || over() || value === (state.window || 0);
  function choice(title, detail, options, disabled = false) {
    const b = button(
      title,
      null,
      () => {
        if (
          model !== state.model ||
          !windowAvailable() ||
          (options.keep ? blocked() : !modelReady())
        ) {
          closeMenu();
          return notice('对话状态已更新，请重新选择窗口。');
        }
        closeMenu();
        post('window', { model, value, ...options });
      },
      'option-row',
    );
    b.disabled = disabled;
    b.setAttribute('aria-description', detail);
    b.title = detail;
    const label = node('span', 'option-text');
    label.appendChild(node('span', '', title));
    if (disabled && options.keep) label.appendChild(node('span', 'option-hint', detail));
    const glyph = options.keep ? 'comment' : options.now ? 'new' : 'windowSize';
    b.append(icon(glyph), label);
    if (options.now) b.appendChild(node('span', 'tag', '设为默认'));
    menu.appendChild(b);
    return b;
  }
  if (!draft) {
    const reason = over()
      ? '超过 ' + capacity.toLocaleString() + ' tokens，请先手动压缩。'
      : value === (state.window || 0)
        ? '当前对话已使用此设置。'
        : state.stale
          ? '规则已更新，请新建对话。'
          : !state.canResize
            ? state.resizeReason || '此对话暂时无法调整。'
            : state.phase === 'history'
              ? '先恢复原对话并核对上下文，新对话默认值不变。'
              : '只调整当前对话，新对话默认值不变。';
    const keep = choice('保留当前对话并切换', reason, { keep: true }, blocked());
    keep.id = 'keepWindow';
    if (over()) {
      keep.classList.add('window-over');
      if (canCompact()) {
        const compact = button('先压缩上下文', 'history', askCompact);
        compact.appendChild(node('span', '', '先压缩上下文'));
        menu.appendChild(compact);
      }
    }
    if (blocked()) menu.appendChild(node('div', 'line'));
  }
  if (draft) {
    choice('应用到草稿和新对话', '保留草稿内容，发送时使用新窗口。', { now: false });
  } else {
    choice('从下一次新对话开始', '仅修改此模型的新对话默认值。', { now: false }, !modelReady());
    choice('立即新建对话', '保留原记录，并将此大小设为默认值。', { now: true }, !modelReady());
  }
  if (value && value > (state.usage?.modelContextWindow || active || 0)) {
    menu.appendChild(node('div', 'settings-hint', '扩大窗口可能增加用量。'));
  }
  positionMenu($('usage'));
  back.focus({ preventScroll: true });
}
function durationLabel(ms) {
  return ms < 1000 ? Math.round(ms) + ' 毫秒' : (ms / 1000).toFixed(2) + ' 秒';
}
function metric(label, value, detail) {
  const row = node('div', 'metric');
  row.append(node('span', '', label), node('span', '', value));
  if (detail) row.title = detail;
  return row;
}
function timingRows(timing) {
  if (!timing) return [];
  const rows = [];
  for (const [ms, title, detail] of [
    [timing.prepMs, '发送准备', '从收到输入到发起请求'],
    [timing.firstTextMs, '首段文字', '从发起请求到首条进度或答复'],
    [timing.toolMs, '工具执行', '并行工具的重叠时间只计一次'],
    [timing.totalMs, '总耗时', '从收到输入开始计算'],
  ]) {
    if (Number.isFinite(ms) && ms >= 0) rows.push(metric(title, durationLabel(ms), detail));
  }
  return rows;
}
function contextSummary(usage) {
  const used = usage?.last?.totalTokens;
  const limit = usage?.modelContextWindow;
  const measured = Number.isFinite(used) && Number.isFinite(limit) && limit > 0;
  const summary = node('div', 'contextSummary');
  const percent = measured ? Math.min(100, Math.round((used * 100) / limit)) + '%' : '';
  const title = metric('上下文窗口', percent);
  title.classList.add('contextTitle');
  summary.appendChild(title);
  if (measured) {
    const bar = node('progress', 'contextMeter');
    bar.max = limit;
    bar.value = Math.min(limit, used);
    bar.setAttribute('aria-label', '上下文用量');
    bar.setAttribute(
      'aria-valuetext',
      used.toLocaleString() + ' / ' + limit.toLocaleString() + ' tokens',
    );
    summary.appendChild(bar);
  }
  if (Number.isFinite(used) || limit) {
    const values = [
      Number.isFinite(used) ? used.toLocaleString() : '—',
      limit ? limit.toLocaleString() : '—',
    ];
    summary.appendChild(
      metric('已用 / 上限', values.join(' / '), '单位为 tokens，容量以模型实际回报为准。'),
    );
  }
  if (Number.isFinite(usage?.total?.totalTokens))
    summary.appendChild(metric('会话累计', usage.total.totalTokens.toLocaleString() + ' tokens'));
  return summary;
}
function contextMenu() {
  const available = windowAvailable();
  const sizes = state.sizes || [];
  const active = state.window || 0;
  const custom = active && !sizes.includes(active);
  const defaultSize = state.nextWindow || 0;
  const defaultCustom = defaultSize && !sizes.includes(defaultSize);
  const timing = timingRows(state.timing);
  const summary = contextSummary(state.usage);
  const options =
    !state.model || (!state.models?.length && state.phase === 'draft')
      ? [
          [
            state.models?.length ? '选择模型后设置窗口' : '连接并选择模型',
            () => modelMenu(true),
            'chart',
            false,
            !!busy(),
          ],
        ]
      : sizes.length
        ? [
            ...[0, ...sizes].map((x) => [
              sizeLabel(x),
              () => chooseWindow(x),
              null,
              x === active,
              !available,
              x === defaultSize ? '新对话默认' : null,
            ]),
            [
              '自定义…',
              customWindow,
              null,
              !!custom,
              !available,
              custom ? sizeLabel(active) : null,
            ],
          ]
        : ['使用模型默认窗口'];
  popup($('usage'), [
    summary,
    timing.length > 0 && [
      '本轮耗时',
      () => popup($('usage'), [['返回', usageMenu, 'back'], '-', ...timing], true),
      'clock',
      false,
      false,
      Number.isFinite(state.timing.totalMs) ? durationLabel(state.timing.totalMs) : null,
      'timing',
    ],
    '-',
    defaultCustom && metric('新对话默认', sizeLabel(defaultSize)),
    state.resizing
      ? '正在调整窗口…'
      : !available && state.model && (state.resizeReason || '请在对话空闲后调整。'),
    ...options,
    '-',
    ['立即压缩上下文', askCompact, 'history', false, !canCompact()],
  ]);
  if (menuAt === $('usage')) {
    menu.dataset.control = 'context';
    for (const item of menu.querySelectorAll('button.selected')) {
      item.setAttribute('aria-checked', 'true');
      item.setAttribute('role', 'menuitemradio');
    }
    menu.setAttribute('aria-label', '上下文窗口');
    positionMenu($('usage'));
  }
}

let frame = 0,
  dirtyItem;
const streamCache = new WeakMap();
function flushStream() {
  const row = dirtyItem;
  dirtyItem = null;
  if (!row) return;
  const index = state.items.at(-1) === row ? state.items.length - 1 : state.items.indexOf(row);
  if (index < 0) return;
  const el = $('messages').children[index];
  if (!el?.isConnected) return;
  const tail = el.querySelector('.streamText');
  if (!tail) return;
  const anchor = viewport.capture();
  updateStream(el, tail, row.text);
  viewport.restore(anchor);
}
function updateStream(el, tail, text) {
  const pos = streamCache.get(tail) || { base: 0, shown: tail.textContent.length, fence: false };
  const chunk = text.slice(pos.shown);
  let boundary = -1;
  if (!pos.fence) {
    const from = streamCache.has(tail) ? Math.max(pos.base, pos.shown - 2) : pos.base;
    const overlap = text.slice(from);
    if (/~~~|\x60{3}/.test(overlap)) pos.fence = true;
    else {
      const split = overlap.lastIndexOf('\n\n');
      if (split >= 0) boundary = from + split;
    }
  }
  if (boundary >= pos.base && boundary + 2 > pos.shown && boundary + 2 - pos.base <= 24576) {
    const block = node('div', 'streamBlock');
    formatted(block, text.slice(pos.base, boundary + 2));
    el.insertBefore(block, tail);
    pos.base = boundary + 2;
    tail.textContent = text.slice(pos.base);
  } else if (chunk) {
    if (tail.lastChild?.nodeType === 3) tail.lastChild.appendData(chunk);
    else tail.appendChild(document.createTextNode(chunk));
  }
  pos.shown = text.length;
  streamCache.set(tail, pos);
}
function appendDelta(msg) {
  if (state.id !== msg.session) return;
  if (msg.seq <= state.seq) return;
  if (msg.seq !== state.seq + 1) {
    liveUI.resync();
    return;
  }
  const end = state.items.at(-1);
  const row =
    end?.id === msg.id
      ? end
      : state.items.findLast((i) => i.id === msg.id && i.kind === 'assistant');
  if (!row || row.complete || row.kind !== 'assistant') {
    liveUI.resync();
    return;
  }
  state.seq = msg.seq;
  if (dirtyItem && dirtyItem !== row) flushStream();
  row.text += msg.delta;
  dirtyItem = row;
  if (!frame)
    frame = requestAnimationFrame(() => {
      frame = 0;
      flushStream();
    });
}
