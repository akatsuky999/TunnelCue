'use strict';
const liveUI = (() => {
  const logs = new Map();
  let ticking,
    adjusting,
    planCard,
    recoveringSignature,
    needsSync = false;
  function token() {
    return (
      crypto.randomUUID?.() ||
      Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) =>
        x.toString(16).padStart(2, '0'),
      ).join('')
    );
  }
  function shortTime(ms) {
    const sec = Math.max(0, Math.floor(ms / 1000));
    return (
      (sec >= 3600 ? Math.floor(sec / 3600) + ':' : '') +
      String(Math.floor(sec / 60) % 60).padStart(2, '0') +
      ':' +
      String(sec % 60).padStart(2, '0')
    );
  }
  function tick() {
    for (const row of logs.values())
      if (!row.done) row.time.textContent = shortTime(Date.now() - row.started);
  }
  function timers() {
    if (!historyOpen && !document.hidden && [...logs.values()].some((r) => !r.done)) {
      if (!ticking) {
        tick();
        ticking = setInterval(tick, 1000);
      }
    } else if (ticking) {
      clearInterval(ticking);
      ticking = null;
    }
  }
  function follow(r, on) {
    r.auto = on;
    r.follow.textContent = on ? '暂停跟随' : '跟随最新';
    r.follow.setAttribute('aria-pressed', String(on));
    r.follow.setAttribute('aria-label', r.follow.textContent);
    r.follow.title = r.follow.textContent;
    if (on) {
      if (r.frozen) {
        r.out.textContent = r.value;
        r.frozen = false;
        r.clip.textContent = '仅显示最近的输出';
      }
      r.out.scrollTop = r.out.scrollHeight;
    }
  }
  function release(r) {
    if (r.token && !r.done)
      vscode.postMessage({
        contextId: state.contextId,
        type: 'watchCommand',
        session: r.session,
        turn: r.turn,
        id: r.id,
        token: r.token,
        open: false,
      });
    r.token = null;
    if (!r.done) {
      r.out.textContent = '';
      r.cmd.textContent = '';
      r.value = '';
      r.frozen = false;
    }
  }
  function subscribe(r) {
    if (
      r.token ||
      !r.el.open ||
      r.done ||
      r.session !== state.id ||
      r.turn !== state.turn ||
      historyOpen ||
      state.approval ||
      state.newer ||
      document.hidden
    )
      return;
    r.token = token();
    r.revision = -1;
    r.value = '';
    r.frozen = false;
    r.clip.textContent = '仅显示最近的输出';
    r.out.textContent = '';
    r.cmd.textContent = '正在读取命令…';
    follow(r, true);
    post('watchCommand', { id: r.id, turn: r.turn, token: r.token, open: true });
  }
  function remove(r) {
    release(r);
    if (r.el.contains(document.activeElement)) input.focus({ preventScroll: true });
    r.el.remove();
    logs.delete(r.id);
    timers();
  }
  function logNode(item) {
    const r = {
      id: item.id,
      session: state.id,
      turn: state.turn,
      started: item.started,
      auto: true,
    };
    const el = (r.el = node('details', 'liveCmd'));
    const head = node('summary', 'liveCmdHead');
    const glyph = icon('terminal');
    const label = (r.label = node('span', 'clip', item.label));
    const time = (r.time = node('span', 'logTime'));
    const arrow = icon('right');
    arrow.classList.add('foldArrow');
    head.append(glyph, label, time, arrow);
    const box = node('div', 'logBox'),
      cmdLine = node('div', 'cmdLine');
    const cmd = (r.cmd = node('pre', 'cmdText'));
    function copy(target, title) {
      const b = button(
        title,
        'copy',
        async () => {
          try {
            await navigator.clipboard.writeText(target.textContent || '');
            b.replaceChildren(icon('check'));
            setTimeout(() => {
              if (b.isConnected) b.replaceChildren(icon('copy'));
            }, 1100);
          } catch {
            notice('请选中需要的文字后复制。');
          }
        },
        'logCopy',
      );
      return b;
    }
    cmdLine.append(cmd, copy(cmd, '复制命令'));
    const log = (r.out = node('pre', 'consoleLog'));
    log.tabIndex = 0;
    log.setAttribute('role', 'log');
    log.setAttribute('aria-live', 'off');
    log.setAttribute('aria-label', '实时命令输出');
    const clip = (r.clip = node('div', 'logClip', '仅显示最近的输出'));
    clip.hidden = true;
    const bar = node('div', 'logActions');
    const bigger = button('放大输出', 'expand', () => {
      const expanded = el.classList.toggle('larger');
      bigger.title = expanded ? '缩小输出' : '放大输出';
      bigger.setAttribute('aria-label', bigger.title);
      bigger.setAttribute('aria-pressed', String(expanded));
      if (r.auto) log.scrollTop = log.scrollHeight;
    });
    const stop = (r.stop = button(
      '停止当前轮次',
      'stop',
      () => {
        if (
          !r.done &&
          r.session === state.id &&
          r.turn === state.turn &&
          state.phase === 'running'
        ) {
          post('interrupt', { turn: r.turn, commandId: r.id });
          stop.disabled = true;
        }
      },
      'logStop',
    ));
    stop.title = '停止当前轮次，已提交的集群作业不会被取消';
    const pause = (r.follow = button('暂停跟随', null, () => follow(r, !r.auto), 'logFollow'));
    bar.append(pause, copy(log, '复制当前输出'), bigger, stop);
    box.append(cmdLine, clip, log, bar);
    el.append(head, box);
    el.ontoggle = () => {
      if (el.open) subscribe(r);
      else if (r.done) remove(r);
      else release(r);
    };
    log.addEventListener(
      'wheel',
      (e) => {
        if (e.deltaY < 0 && r.auto) follow(r, false);
      },
      { passive: true },
    );
    log.addEventListener('keydown', (e) => {
      if (['Home', 'ArrowUp', 'PageUp'].includes(e.key)) follow(r, false);
      if (e.key === 'End') follow(r, true);
    });
    log.addEventListener(
      'scroll',
      () => {
        if (r.auto && log.scrollHeight - log.clientHeight - log.scrollTop > 6) follow(r, false);
      },
      { passive: true },
    );
    return r;
  }
  function syncLogs(s, previous) {
    const entries = s.terminals || [];
    const ids = new Set(entries.map((x) => x.id));
    for (const r of logs.values()) {
      if (r.session !== s.id || r.turn !== s.turn || (!ids.has(r.id) && !(r.done && r.el.open))) {
        remove(r);
        continue;
      }
      if (s.approval || historyOpen || s.newer || s.bindingVersion !== previous.bindingVersion)
        release(r);
      if (r.el.open) subscribe(r);
    }
    for (const item of entries) {
      if (logs.has(item.id)) continue;
      const r = logNode(item);
      logs.set(item.id, r);
      $('liveTools').appendChild(r.el);
    }
    show('liveTools', !!logs.size && !s.approval && !s.newer);
    timers();
  }
  function terminal(msg) {
    const r = logs.get(msg.id);
    if (
      !r ||
      msg.session !== state.id ||
      msg.turn !== state.turn ||
      r.session !== msg.session ||
      !r.token ||
      msg.token !== r.token ||
      r.done ||
      msg.revision <= r.revision ||
      !r.el.open
    )
      return;
    if (
      !msg.replace &&
      (r.revision < 0 ||
        msg.baseRevision !== r.revision ||
        msg.from !== r.value.length ||
        !Number.isSafeInteger(msg.drop) ||
        msg.drop < 0 ||
        msg.drop > r.value.length)
    ) {
      release(r);
      subscribe(r);
      return;
    }
    const anchor = viewport.capture(),
      top = r.out.scrollTop;
    r.revision = msg.revision;
    if (typeof msg.command === 'string') r.cmd.textContent = msg.command || '远端命令';
    r.value = msg.replace ? msg.output : r.value.slice(msg.drop) + msg.output;
    r.frozen = !!(!msg.done && !r.auto && (r.frozen || msg.drop || (msg.replace && msg.clipped)));
    if (r.frozen) r.clip.textContent = '有新输出，点击「跟随最新」查看';
    else if (msg.replace || msg.drop) r.out.textContent = r.value;
    else if (msg.output) {
      if (r.out.lastChild?.nodeType === 3) r.out.lastChild.appendData(msg.output);
      else r.out.appendChild(document.createTextNode(msg.output));
    }
    r.clip.hidden = !msg.clipped && !r.frozen;
    if (msg.done) {
      r.done = true;
      r.stop.hidden = true;
      r.el.classList.add('finished');
      r.el.classList.toggle('problem', !!msg.warning);
      r.label.textContent = msg.warning ? '执行结果需核对' : '命令已结束';
      r.time.textContent = msg.tag || '已结束';
      if (!r.out.textContent) r.out.textContent = '无输出';
      timers();
    }
    r.out.scrollTop = r.auto ? r.out.scrollHeight : top;
    viewport.restore(anchor);
  }
  function describePlan(plan, active) {
    const steps = plan.steps || [];
    const done = steps.reduce((n, x) => n + Number(x.status === 'completed'), 0);
    const current = steps.find((x) => x.status === 'inProgress');
    const heading = active
      ? '执行计划'
      : plan.outcome === 'interrupted'
        ? '计划已中断'
        : plan.outcome === 'failed'
          ? '计划未完成'
          : done === steps.length
            ? '计划已完成'
            : '执行计划';
    const progress = steps.length ? done + ' / ' + steps.length : '';
    return { heading, progress, current: current?.step };
  }
  function stepList(plan) {
    const nodes = [];
    if (plan.explanation) nodes.push(node('p', 'planReason', plan.explanation));
    const list = node('ol', 'planList');
    for (const item of plan.steps || []) {
      const li = node('li');
      const status = item.status;
      li.dataset.status = status;
      if (status === 'inProgress') li.setAttribute('aria-current', 'step');
      const dot = node('span', 'stepState');
      if (status === 'completed') dot.appendChild(icon('check'));
      li.append(
        dot,
        node(
          'span',
          'sr',
          status === 'completed' ? '已完成' : status === 'inProgress' ? '进行中' : '待处理',
        ),
        node('span', 'stepWords', item.step),
      );
      list.appendChild(li);
    }
    nodes.push(list);
    return nodes;
  }
  function historyPlan(item) {
    const el = node('details', 'planArchive');
    const head = node('summary');
    const { heading, progress } = describePlan(item, false);
    const arrow = icon('right');
    arrow.classList.add('foldArrow');
    head.append(
      icon('listCheck'),
      node('span', 'clip', heading),
      node('span', 'planCount', progress),
      arrow,
    );
    const body = node('div', 'planArchiveBody');
    el.append(head, body);
    disclose(
      el,
      JSON.stringify([state.id, 'plan', item.id]),
      () => body.replaceChildren(...stepList(item)),
      () => body.replaceChildren(),
    );
    return el;
  }

  function syncPlan(s, prev) {
    const plan = s.executionPlan;
    const active = !!(plan || s.proposal) && s.phase === 'running';
    if (s.id !== prev.id || s.turn !== prev.turn || !active || s.approval || !s.canSteer)
      adjusting = null;
    show('steerMode', !!adjusting);
    if (!active) {
      if (planCard) {
        $('planDock').replaceChildren();
        planCard = null;
      }
      show('planDock', false);
      return;
    }
    show('planDock', !s.approval);
    if (!planCard || s.id !== prev.id || s.turn !== prev.turn) {
      const toggle = button(
        '展开执行计划',
        null,
        () => {
          const showSteps = toggle.getAttribute('aria-expanded') !== 'true';
          toggle.setAttribute('aria-expanded', String(showSteps));
          toggle.title = showSteps ? '收起执行计划' : '展开执行计划';
          toggle.setAttribute('aria-label', toggle.title);
          show('planDetails', showSteps);
          if (showSteps)
            details.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
        },
        'planToggle',
      );
      toggle.setAttribute('aria-controls', 'planDetails');
      toggle.setAttribute('aria-expanded', 'false');
      const copy = node('span', 'planCaption');
      const title = node('span', 'planTitle');
      const now = node('span', 'clip planNow');
      const count = node('span', 'planCount');
      const arrow = icon('down');
      copy.append(title, now);
      toggle.append(icon('listCheck'), copy, count, arrow);
      const edit = button(
        '即时补充要求',
        'new',
        () => {
          if (!state.canSteer || state.phase !== 'running' || state.approval) return;
          adjusting = { id: state.id, turn: state.turn };
          show('steerMode', true);
          syncInput();
          input.focus();
        },
        'planEdit',
      );
      edit.title = '在输入框补充要求，确认发送后交给当前轮次';
      const header = node('div', 'planHeader');
      header.append(toggle, edit);
      const details = node('div', 'planDetails');
      details.id = 'planDetails';
      details.hidden = true;
      details.tabIndex = 0;
      details.setAttribute('aria-label', '计划步骤');
      $('planDock').replaceChildren(header, details);
      planCard = { toggle, title, count, now, details, edit };
    }
    const c = planCard;
    c.edit.disabled = !s.canSteer || !!s.stale;
    if (plan && c.rev === plan.revision && c.key === plan.id) return;
    c.rev = plan?.revision;
    c.key = plan?.id;
    const desc = plan ? describePlan(plan, true) : { heading: '计划草案', current: s.proposal };
    c.title.textContent = desc.heading;
    c.count.textContent = desc.progress || '';
    c.now.textContent = desc.current || '';
    c.now.title = desc.current || '';
    c.now.hidden = !desc.current;
    const top = c.details.scrollTop;
    c.details.replaceChildren(...(plan ? stepList(plan) : [node('p', 'planReason', s.proposal)]));
    c.details.scrollTop = top;
  }
  function clearSteer() {
    adjusting = null;
    show('steerMode', false);
  }
  function steer() {
    return (
      adjusting &&
      adjusting.id === state.id &&
      adjusting.turn === state.turn &&
      state.phase === 'running'
    );
  }

  const descriptions = {
    saved: '已保存到本机',
    saving: '正在保存…',
    memory: '仅保留在内存',
    none: '等待首个恢复点',
    stale: '快照不完整',
    saveFailed: '保存失败',
    checking: '正在核对…',
    review: '上次操作待核对',
  };
  function pointTitle(r) {
    if (!r.saved) return '尚无已保存的恢复点';
    const stamp = Number.isFinite(r.at)
      ? new Date(r.at).toLocaleString('zh-CN', {
          month: 'numeric',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      : '';
    return [r.number ? '已保存至第 ' + r.number + ' 轮' : '已有本机恢复点', stamp]
      .filter(Boolean)
      .join(' · ');
  }
  function meter(label, value, limit) {
    const row = node('div', 'checkpointMeter');
    row.title = '本机存储容量，按压缩前计算';
    const title = node('div', 'meterTitle');
    const unit = 1024 * 1024;
    const amount = Number.isFinite(value)
      ? value > 0 && value < unit / 10
        ? '< 0.1'
        : (value / unit).toFixed(1)
      : '—';
    title.append(node('span', '', label), node('span', '', amount + ' / ' + limit / unit + ' MiB'));
    row.appendChild(title);
    if (Number.isFinite(value)) {
      const bar = node('progress');
      bar.max = limit;
      bar.value = Math.min(limit, value);
      bar.setAttribute('aria-label', label);
      bar.dataset.level =
        value >= limit * 0.95 ? 'critical' : value >= limit * 0.8 ? 'high' : 'normal';
      row.appendChild(bar);
    }
    return row;
  }
  function recoveryMenu(force = false) {
    const r = state.recovery,
      anchor = $('checkpoint');
    if (!r) return;
    if (menuAt === anchor && !force) {
      closeMenu();
      return;
    }
    const active = menu.contains(document.activeElement)
      ? document.activeElement.dataset.action
      : null;
    const top = force ? menu.scrollTop : 0;
    showControl(anchor, 'recovery');
    menu.setAttribute('aria-label', '会话恢复点');
    const header = node('div', 'restoreSummary');
    header.append(
      node('strong', '', pointTitle(r)),
      node(
        'span',
        '',
        r.verified && r.kind === 'saved' ? '本机记录已核对' : descriptions[r.kind] || '会话恢复点',
      ),
    );

    if (r.warning) header.appendChild(node('span', 'caution', r.warning));
    if (r.reason) header.appendChild(node('span', 'caution', r.reason));
    if (r.paused) header.appendChild(node('span', '', '待发消息仅保留在当前窗口。'));
    menu.append(
      header,
      node('div', 'line'),
      meter('原生快照', r.source, r.nativeLimit),
      meter('本机记录', r.record, r.recordLimit),
    );
    const actions = [];
    function option(test, action, label, glyph) {
      if (!test) return;
      const b = button(label, glyph, () => {
        closeMenu();
        if (action === 'handoff') rememberComposer();
        if (action === 'retryHistory') post('retryHistory');
        else post('recovery', { action });
      });
      b.dataset.action = action;
      b.appendChild(node('span', 'clip', label));
      actions.push(b);
    }
    option(state.canRetryHistory, 'retryHistory', '重新加载历史', 'restore');
    option(r.canRetry, 'retry', '重试保存', 'restore');
    option(r.canVerify, 'verify', '核对本机恢复点', 'shield');
    option(r.canResume, 'resume', '连接到原会话', 'laptop');
    option(r.canReview, 'review', '确认已核对中断结果', 'check');
    option(r.canHandoff, 'handoff', '生成交接草稿', 'branch');
    if (actions.length) menu.append(node('div', 'line'), ...actions);
    const handoff = actions.find((action) => action.dataset.action === 'handoff');
    if (handoff) handoff.title = '保留作业号和修改路径，生成后不会自动发送。';
    positionMenu(anchor);
    menu.scrollTop = top;
    const focus = actions.find((b) => b.dataset.action === active) || actions[0];
    if (!force || active) focus?.focus({ preventScroll: true });
  }
  function syncRecovery(s) {
    const r = s.recovery;
    show('checkpoint', !!r);
    show('restoreAlert', !!r?.warning && !s.historyError && !s.approval);
    if (!r) {
      recoveringSignature = null;
      if (menuAt === $('checkpoint')) closeMenu();
      return;
    }
    const sig = JSON.stringify([r, s.canRetryHistory]);
    if (sig === recoveringSignature) return;
    recoveringSignature = sig;
    const anchor = $('checkpoint');
    const label = '恢复点 · ' + pointTitle(r) + ' · ' + (descriptions[r.kind] || '');
    anchor.title = label;
    anchor.setAttribute('aria-label', label);
    anchor.dataset.level = r.warning ? 'warn' : r.kind;
    if (r.warning) text('restoreMessage', r.warning);
    if (menuAt === anchor) recoveryMenu(true);
  }
  function sync(s, prev) {
    syncLogs(s, prev);
    syncPlan(s, prev);
    syncRecovery(s);
    show('retryHistory', !!s.canRetryHistory);
    $('retryHistory').disabled = !!s.historyLoading;
    show('pageForward', !!s.newer);
    show('returnLatest', !!s.newer);
  }
  function visibility() {
    for (const r of logs.values()) {
      if (historyOpen || document.hidden) release(r);
      else subscribe(r);
    }
    timers();
  }
  function resync() {
    if (needsSync) return;
    needsSync = true;
    post('ready', { incremental: 1 });
  }
  function patch(msg) {
    if (msg.seq <= state.seq || needsSync) return;
    if (
      msg.id !== state.id ||
      msg.base !== state.seq ||
      msg.seq !== state.seq + 1 ||
      !Number.isSafeInteger(msg.keep) ||
      msg.keep < 0 ||
      msg.keep > state.items.length
    )
      return resync();
    const { keep, retain, base, ...next } = msg;
    next.type = 'state';
    next.items = state.items.slice(0, keep).concat(msg.items);
    for (const k of retain || [])
      if (['threads', 'models', 'executionPlan', 'proposal'].includes(k)) next[k] = state[k];
    render(next, keep);
  }
  function bind() {
    $('checkpoint').onclick = () => recoveryMenu();
    $('restoreAlert').onclick = () => recoveryMenu(true);
    $('retryHistory').onclick = () => post('retryHistory');
    $('cancelSteer').onclick = () => {
      clearSteer();
      syncInput();
      input.focus();
    };
    $('newer').onclick = () => post('newer');
    $('returnLatest').onclick = () => post('latest');
    document.addEventListener('visibilitychange', visibility);
  }
  return {
    bind,
    terminal,
    visibility,
    sync,
    historyPlan,
    steer,
    clearSteer,
    resync,
    patch,
    accept() {
      needsSync = false;
    },
  };
})();
