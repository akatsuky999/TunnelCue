'use strict';

const actions = {
  search: ['搜索文件', '次搜索'],
  read: ['读取文件', '次读取'],
  list: ['查看目录', '次目录查看'],
  log: ['查看日志', '次日志查看'],
  queue: ['查询作业队列', '次队列查询'],
  gpu: ['查看 GPU 状态', '次 GPU 查看'],
  cluster: ['查询分区状态', '次分区查询'],
  batch: ['执行作业提交命令', '次作业提交命令'],
  cancel: ['执行作业取消命令', '次作业取消命令'],
  preflight: ['检查作业配置', '次配置检查'],
  terminal: ['执行命令', '条命令'],
};
function task(row) {
  if (row.tool !== 'terminal') return row.tool;
  const cmd = String(row.command ?? '')
    .trim()
    .replace(/^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh\s+-l?c\s+(['"])(.*)\1$/, '$2')
    .trim();
  if (/[;&|`<>\n\r$]/.test(cmd)) return 'terminal';
  const first = cmd.split(/\s+/, 1)[0].split('/').at(-1);
  if (['rg', 'grep', 'find', 'fd'].includes(first)) return 'search';
  if (['ls', 'tree'].includes(first)) return 'list';
  if (['squeue', 'sacct'].includes(first)) return 'queue';
  if (first === 'sinfo') return 'cluster';
  if (
    first === 'nvidia-smi' &&
    /^(?:\/(?:usr\/)?bin\/)?nvidia-smi(?:\s+(?:-q|-L|--query-[a-z-]+=[\w.,-]+|--format=[\w.,-]+))*$/.test(
      cmd,
    )
  )
    return 'gpu';
  if (first === 'sbatch') return /^\S+\s+--test-only(?:\s|$)/.test(cmd) ? 'preflight' : 'batch';
  if (first === 'scancel') return 'cancel';
  if (['cat', 'head', 'tail', 'less', 'wc'].includes(first))
    return /\.(log|err|out)(?:\s|$)/i.test(cmd) ? 'log' : 'read';
  return 'terminal';
}
function activity(row, action) {
  return (
    row.kind === 'summary' ||
    (row.kind === 'tool' &&
      !row.warning &&
      row.tool !== 'edit' &&
      row.text !== '执行计划' &&
      !row.job &&
      !['batch', 'cancel'].includes(action))
  );
}
function label(command) {
  return '正在' + actions[task({ tool: 'terminal', command })][0];
}
function itemLabel(row, action) {
  if (row.kind === 'summary') return '思考摘要';
  if (row.job || row.tool !== 'terminal') return row.text;
  if (row.warning) {
    if (row.status === 'unknown') return '命令结果未确认';
    if (row.status === 'declined' || row.tag === '已拒绝') return '命令被拒绝';
    if (['interrupted', 'cancelled'].includes(row.status || row.tag)) return '命令已停止';
    return '命令执行未成功';
  }
  return actions[action]?.[0] || '执行命令';
}
function step(row, action) {
  const revision = row.revision ?? (row.kind === 'tool' ? 0 : row.text.length);
  const part = {
    id: row.id,
    kind: row.kind,
    tool: row.tool,
    action,
    tag: row.tag,
    text: itemLabel(row, action),
    revision,
  };
  if (Number.isFinite(row.startedAt) && row.endedAt > row.startedAt)
    part.duration = row.endedAt - row.startedAt;
  if (row.warning) part.warning = true;
  if (row.job) part.job = row.job;
  if (row.locations) part.locations = row.locations;
  return part;
}
function elapsed(ms) {
  if (ms < 1000) return '不到 1 秒';
  const t = Math.floor(ms / 1000);
  const units = [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60];
  return units
    .map((v, i) => (v ? v + ' ' + ['小时', '分', '秒'][i] : ''))
    .filter(Boolean)
    .join(' ');
}
function describe(group) {
  const totals = new Map();
  for (const part of group.children) {
    if (part.kind === 'tool') totals.set(part.action, (totals.get(part.action) || 0) + 1);
  }
  const names = [];
  for (const [type, n] of totals) {
    const action = actions[type] || actions.terminal;
    names.push(n === 1 && type !== 'terminal' ? action[0] : n + ' ' + action[1]);
  }
  if (names.length > 2) names.splice(1, names.length - 1, '等 ' + group.count + ' 项操作');
  if (!names.length && !group.elapsed) names.push('思考摘要');
  return [group.elapsed && '用时 ' + group.elapsed, ...names].filter(Boolean).join(' · ');
}
function project(items, running) {
  const out = [];
  let group, lastGroup, turn;
  function finishTurn() {
    if (lastGroup?.end > lastGroup?.time)
      lastGroup.elapsed = elapsed(lastGroup.end - lastGroup.time);
    lastGroup = null;
  }
  for (const row of items) {
    if (row === running?.executionPlan) continue;
    const boundary =
      row.kind === 'user'
        ? row.turnId == null || turn !== row.turnId
        : row.turnId != null && turn != null && turn !== row.turnId;
    if (boundary) finishTurn();
    if (boundary || row.kind === 'user') group = null;
    if (row.turnId != null || row.kind === 'user') turn = row.turnId;
    const action = task(row);
    if (!activity(row, action)) {
      group = null;
      if (row.kind === 'tool') out.push(step(row, action));
      else {
        const { body, command, output, aggregatedOutput, ...visible } = row;
        out.push(visible);
      }
      continue;
    }
    if (!group) {
      group = lastGroup = {
        kind: 'work',
        id: 'work-' + row.id,
        count: 0,
        children: [],
        time: row.time,
      };
      out.push(group);
    }
    if (row.kind === 'tool' && row.tool === 'terminal') group.count++;
    group.children.push(step(row, action));
    if (row.end) group.end = row.end;
  }
  finishTurn();
  for (const row of out) if (row.kind === 'work') row.text = describe(row);
  if (
    group &&
    !group.end &&
    running?.phase === 'running' &&
    !running.approval &&
    !running.terminals?.size &&
    running.activity &&
    (!running.started || !group.time || running.started === group.time)
  ) {
    group.live = true;
    group.label = running.activity;
  }
  return out;
}
function finish(s) {
  const end = Date.now();
  for (let i = s.items.length - 1; i >= 0; i--) {
    const x = s.items[i];
    if (x.kind === 'user' && (!s.turnId || x.turnId !== s.turnId)) break;
    if (s.turnId && x.turnId !== s.turnId) break;
    if (activity(x, task(x)) && !x.end) x.end = end;
  }
}
const PAGE = 12,
  MAX_TURNS = 36;
function boundary(items, end, n) {
  for (let i = end - 1; i >= 0; i--) {
    if (items[i].kind === 'user' && --n === 0) {
      for (let j = i - 1; j >= 0; j--) if (items[j].kind === 'user') return i;
      return 0;
    }
  }
  return 0;
}
function range(s) {
  const end = s.readUntil
    ? s.items.findLastIndex((x) => x.id === s.readUntil && x.kind === 'user')
    : -1;
  const to = end > 0 ? end : s.items.length;
  return { from: boundary(s.items, to, Math.min(s.depth || PAGE, MAX_TURNS)), to };
}
function move(s, direction) {
  const { from, to } = range(s);
  if (direction === 'older' && from > 0) {
    const depth = s.depth || PAGE;
    if (depth < MAX_TURNS) s.depth = Math.min(depth + PAGE, MAX_TURNS);
    else s.readUntil = s.items[boundary(s.items, to, PAGE)]?.id;
  } else if (direction === 'newer' && to < s.items.length) {
    let turns = PAGE;
    s.readUntil = undefined;
    for (let i = to; i < s.items.length; i++)
      if (s.items[i].kind === 'user' && turns-- === 0) {
        s.readUntil = s.items[i].id;
        break;
      }
  } else if (direction === 'latest') {
    s.depth = PAGE;
    s.readUntil = undefined;
  }
}
function page(s) {
  const { from, to } = range(s);
  return {
    items: project(s.items.slice(from, to), s),
    older: from > 0,
    newer: to < s.items.length,
  };
}
module.exports = { project, page, finish, label, move, range };
