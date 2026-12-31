'use strict';
const expanded = new Set();
function clearActivityCache() {
  expanded.clear();
}
const activityRows = new WeakMap();
function disclose(element, key, render, release) {
  let expiry;
  element.ontoggle = () => {
    clearTimeout(expiry);
    if (element.open) {
      expanded.add(key);
      render();
    } else {
      expanded.delete(key);
      expiry = setTimeout(() => {
        if (!element.open) release();
      }, 320);
    }
  };
  if (expanded.has(key)) {
    element.open = true;
    render();
  }
}
function drawWork(item) {
  const area = node('details', 'work');
  const title = node('summary', 'workTitle');
  const caption = node('span', 'activity-caption');
  const arrow = icon('right');
  arrow.classList.add('foldArrow');
  title.append(caption, arrow);
  const steps = node('div', 'steps');
  area.append(title, steps);
  const entry = { title, caption, steps, visible: 36, rows: new Map() };
  activityRows.set(area, entry);
  updateWork(area, item);
  disclose(
    area,
    JSON.stringify([state.id, 'work', item.id]),
    () => updateSteps(entry),
    () => {
      entry.rows.clear();
      steps.replaceChildren();
      entry.visible = 36;
    },
  );
  return area;
}
function updateWork(area, item) {
  const entry = activityRows.get(area);
  if (!entry) return;
  const { title, caption } = entry;
  const live = !!item.live;
  const next = live ? item.label || '处理中' : item.text;
  if (area.dataset.live !== String(live)) area.dataset.live = String(live);
  if (caption.textContent !== next) {
    const old = caption.textContent;
    caption.textContent = next;
    title.title = next;
    if (
      old &&
      area.isConnected &&
      !document.body.classList.contains('vscode-reduce-motion') &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      caption.animate?.([{ opacity: 0.45 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
  }
  caption.classList.toggle('activeLabel', live);
  if (live) {
    const symbol = next.includes('命令')
      ? 'terminal'
      : next.includes('查询')
        ? 'queue'
        : next.includes('修改')
          ? 'new'
          : next.includes('搜索')
            ? 'search'
            : next.includes('读取')
              ? 'file'
              : next.includes('日志') || next.includes('GPU')
                ? 'chart'
                : 'thought';
    if (entry.symbol !== symbol) {
      entry.liveIcon?.remove();
      entry.liveIcon = icon(symbol);
      entry.symbol = symbol;
      title.prepend(entry.liveIcon);
    }
  } else {
    entry.liveIcon?.remove();
    entry.liveIcon = null;
    entry.symbol = null;
  }
  entry.item = item;
  if (area.open) updateSteps(entry);
}
function updateSteps(entry) {
  const { steps, item, rows } = entry;
  const visible = item.children.slice(0, entry.visible);
  const ids = new Set(visible.map((x) => x.id));
  for (const [id, d] of rows)
    if (!ids.has(id)) {
      d.remove();
      rows.delete(id);
    }
  visible.forEach((part, i) => {
    let d = rows.get(part.id);
    if (!d) {
      d = receipt(part);
      rows.set(part.id, d);
    } else updateReceipt(d, part);
    if (steps.children[i] !== d) steps.insertBefore(d, steps.children[i] || null);
  });
  if (entry.visible < item.children.length) {
    if (!entry.more) {
      entry.more = button(
        '查看更多步骤',
        'down',
        () => {
          const first = entry.visible;
          entry.visible += 36;
          updateSteps(entry);
          steps.children[first]?.querySelector('summary')?.focus({ preventScroll: true });
        },
        'stepMore',
      );
      entry.more.append(node('span', '', '查看更多步骤'));
    }
    if (!entry.more.isConnected || steps.lastChild !== entry.more) steps.append(entry.more);
  } else entry.more?.remove();
}
function updateReceipt(d, item) {
  const row = activityRows.get(d);
  const changed = row.item?.revision !== item.revision;
  row.item = item;
  if (row.caption.textContent !== item.text) row.caption.textContent = item.text;
  const tag = item.tag === '退出码 0' || item.tag === '已完成' ? '' : item.tag || '';
  if (row.tag.textContent !== tag) row.tag.textContent = tag;
  const hint = [
    item.text,
    item.tag,
    item.duration > 0 ? Math.max(0.1, item.duration / 1000).toFixed(1) + ' 秒' : '',
  ]
    .filter(Boolean)
    .join(' · ');
  if (row.head.title !== hint) row.head.title = hint;
  if (changed && d.open) requestDetail(d);
}
function requestDetail(d) {
  const row = activityRows.get(d);
  const { item, body } = row;
  if (row.pending || (row.received && row.revision >= item.revision)) return;
  row.pending = true;
  if (!row.received) body.textContent = '正在读取…';
  post('detail', { id: item.id, revision: item.revision });
}
function receipt(item) {
  const d = node('details', 'receipt'),
    head = node('summary');
  const kind =
    item.kind === 'summary'
      ? 'thought'
      : item.kind === 'assistant'
        ? 'comment'
        : item.job
          ? 'queue'
          : item.action || item.tool;
  const glyph =
    {
      read: 'file',
      list: 'folder',
      edit: 'new',
      log: 'chart',
      search: 'search',
      queue: 'queue',
      batch: 'queue',
      cancel: 'stop',
      gpu: 'chart',
      cluster: 'queue',
      preflight: 'file',
      thought: 'thought',
      comment: 'comment',
    }[kind] || 'terminal';
  const caption = node('span', 'receipt-title');
  const tag = node('span', 'tag');
  const arrow = icon('right');
  arrow.classList.add('foldArrow');
  head.append(icon(glyph), caption, tag, arrow);
  d.dataset.id = item.id;
  d.dataset.kind = kind;
  const body = node('div', 'toolBody');
  d.append(head, body);
  activityRows.set(d, { head, caption, tag, body });
  updateReceipt(d, item);
  for (const [index, loc] of (item.locations || []).entries()) {
    const link = button(loc.path, 'file', () => post('reveal', { id: item.id, index }), 'jump');
    link.append(node('span', 'clip', loc.path + (loc.line ? ' · L' + loc.line : '')));
    d.appendChild(link);
  }
  disclose(
    d,
    JSON.stringify([state.id, 'step', item.id]),
    () => requestDetail(d),
    () => {
      const row = activityRows.get(d);
      row.received = row.pending = false;
      row.prose = null;
      body.replaceChildren();
    },
  );
  return d;
}
function activityCopy(value, label) {
  const b = button(
    label,
    'copy',
    async () => {
      try {
        await navigator.clipboard.writeText(value);
        b.replaceChildren(icon('check'));
        b.title = '已复制';
        setTimeout(() => {
          b.replaceChildren(icon('copy'));
          b.title = label;
        }, 1300);
      } catch {
        notice('复制失败，请选中文字手动复制。');
      }
    },
    'stepCopy',
  );
  return b;
}
function activityShell(msg) {
  const shell = node('div', 'stepShell');
  if (typeof msg.command === 'string' && msg.command.trim()) {
    const line = node('div', 'stepCommand');
    const pre = node('pre', '', msg.command);
    const toggle = () => {
      const open = line.classList.toggle('unclamped');
      pre.setAttribute('aria-expanded', String(open));
      pre.title = open ? '收起命令' : '展开完整命令';
    };
    line.append(pre, activityCopy(msg.command, '复制命令'));
    shell.append(line);
    requestAnimationFrame(() => {
      if (!pre.isConnected || pre.scrollHeight <= pre.clientHeight + 1) return;
      pre.tabIndex = 0;
      pre.setAttribute('role', 'button');
      pre.setAttribute('aria-expanded', 'false');
      pre.title = '展开完整命令';
      pre.onclick = () => {
        if (!window.getSelection()?.toString()) toggle();
      };
      pre.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggle();
        }
      };
    });
    const output = node('div', 'stepOutput');
    const text = msg.output || '';
    const out = node('div', 'stepLog', text || '无输出');
    out.tabIndex = 0;
    out.setAttribute('aria-label', '命令输出');
    output.append(out);
    if (text) output.append(activityCopy(text, '复制输出'));
    shell.append(output);
  } else {
    const text = msg.body || '操作已完成';
    const legacy = node('div', 'stepOutput');
    legacy.append(node('pre', 'stepLog', text), activityCopy(text, '复制详情'));
    shell.append(legacy);
  }
  return shell;
}
function setBody(msg) {
  if (msg.session !== state.id) return;
  for (const d of document.querySelectorAll('details.receipt[open]')) {
    const row = activityRows.get(d);
    if (!row || msg.id !== row.item.id || !row.pending) continue;
    row.pending = false;
    if (msg.revision != null && msg.revision < row.item.revision) {
      requestDetail(d);
      continue;
    }
    const { body, item } = row;
    if (item.kind === 'tool') body.replaceChildren(activityShell(msg));
    else {
      let prose = row.prose;
      if (!prose) {
        prose = row.prose = node('div', 'stepProse');
        prose.tabIndex = 0;
        prose.setAttribute('aria-label', item.text);
      }
      const top = prose.scrollTop;
      const follow = prose.scrollHeight - top - prose.clientHeight < 8;
      const fragment = document.createDocumentFragment();
      formatted(fragment, msg.body || '暂无摘要');
      prose.replaceChildren(fragment);
      if (prose.parentNode !== body) body.replaceChildren(prose);
      prose.scrollTop = follow && state.phase === 'running' ? prose.scrollHeight : top;
    }
    row.received = true;
    row.revision = msg.revision ?? item.revision;
  }
}
