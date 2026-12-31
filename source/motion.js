'use strict';

const viewport = (() => {
  let following = true,
    remembered,
    lastTop = 0,
    jumping = 0,
    pressed,
    resizing;
  const slack = 2;
  const reduced = () =>
    document.body.classList.contains('vscode-reduce-motion') ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const max = () => Math.max(0, main.scrollHeight - main.clientHeight);
  const distance = () => Math.max(0, max() - main.scrollTop);
  const visible = () => !historyOpen && !main.hidden && main.clientHeight > 0;
  function move(y) {
    main.scrollTop = y;
    lastTop = main.scrollTop;
  }
  function cancelJump() {
    if (jumping) cancelAnimationFrame(jumping);
    jumping = 0;
  }
  function firstVisible(children, top) {
    let lo = 0,
      hi = children.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (children[mid].getBoundingClientRect().bottom <= top) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  function bookmark() {
    if (!visible() || following) return null;
    const top = main.getBoundingClientRect().top,
      rows = $('messages').children;
    const i = firstVisible(rows, top);
    const row = rows[i];
    if (!row) return { top: main.scrollTop };
    const block = row.classList.contains('assistant') ? firstVisible(row.children, top) : -1;
    const target = row.children[block] || row;
    return {
      id: state.items?.[i]?.id,
      index: i,
      block,
      top: main.scrollTop,
      offset: target.getBoundingClientRect().top - top,
    };
  }
  function capture() {
    if (!visible() || jumping) return null;
    if (Math.abs(main.scrollTop - lastTop) > slack) following = distance() <= slack;
    return bookmark();
  }
  function restore(point) {
    if (!visible() || jumping) return;
    following = !point;
    if (!point) {
      move(max());
    } else {
      const i = point.id == null ? point.index : state.items?.findIndex((x) => x.id === point.id);
      const row = $('messages').children[i];
      const target = row?.children[point.block] || row;
      const delta =
        target &&
        target.getBoundingClientRect().top - main.getBoundingClientRect().top - point.offset;
      move(Number.isFinite(delta) ? main.scrollTop + delta : point.top);
      if (distance() <= slack && !pressed) following = true;
    }
    remembered = bookmark();
    updateBottom();
  }
  function select(point) {
    cancelJump();
    pressed = undefined;
    remembered = point;
    following = !point;
    restore(point);
  }
  function onScroll() {
    if (!visible()) return;
    if (Math.abs(main.scrollTop - lastTop) > slack) {
      if (jumping) cancelJump();
      pressed = undefined;
      following = distance() <= slack;
      remembered = bookmark();
      lastTop = main.scrollTop;
    }
    updateBottom();
  }
  function jump() {
    cancelJump();
    pressed = undefined;
    const start = performance.now(),
      gap = distance();
    following = true;
    remembered = null;
    if (reduced() || gap <= 24 || gap > main.clientHeight * 3) return restore(null);
    const frame = (now) => {
      if (!visible()) {
        jumping = 0;
        return;
      }
      const fraction = Math.min(1, Math.max(0, now - start) / 260);
      move(max() - gap * (1 - fraction) ** 3);
      jumping = fraction < 1 ? requestAnimationFrame(frame) : 0;
      updateBottom();
    };
    jumping = requestAnimationFrame(frame);
  }
  function beginReading() {
    cancelJump();
    pressed = undefined;
    following = false;
    remembered = bookmark();
  }
  function resize() {
    if (resizing) return;
    resizing = requestAnimationFrame(() => {
      resizing = 0;
      if (visible() && !jumping) {
        if (pressed?.button.isConnected) {
          const dy =
            pressed.button.getBoundingClientRect().top -
            main.getBoundingClientRect().top -
            pressed.offset;
          move(main.scrollTop + dy);
          remembered = bookmark();
        } else restore(remembered);
      }
      if (menuAt) positionMenu(menuAt);
    });
  }
  function bind() {
    main.setAttribute('tabindex', '0');
    main.setAttribute('aria-label', '当前对话');
    main.addEventListener(
      'wheel',
      (e) => {
        if (e.deltaY < 0) beginReading();
        else cancelJump();
      },
      { passive: true },
    );
    main.addEventListener('pointerdown', cancelJump);
    main.addEventListener('touchstart', cancelJump, { passive: true });
    main.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || e.isComposing || e.target !== main) return;
      if (e.key === 'End') {
        e.preventDefault();
        jump();
      } else if (['Home', 'PageUp', 'ArrowUp'].includes(e.key)) beginReading();
    });
    main.addEventListener(
      'click',
      (e) => {
        const button = e.target.closest('summary');
        if (!button || e.target.closest('button, a, [role="link"]')) return;
        beginReading();
        const lock = {
          button,
          offset: button.getBoundingClientRect().top - main.getBoundingClientRect().top,
        };
        pressed = lock;
        setTimeout(() => {
          if (pressed !== lock) return;
          pressed = undefined;
          if (visible()) {
            following = distance() <= slack;
            remembered = bookmark();
          }
        }, 320);
      },
      true,
    );
    main.addEventListener('scroll', onScroll, { passive: true });
    const observer = new ResizeObserver(resize);
    for (const el of [main, $('messages'), $('activity'), $('footer'), $('handoff')])
      observer.observe(el);
    document.addEventListener('visibilitychange', () => {
      document.body.toggleAttribute('data-inactive', document.hidden);
      if (document.hidden) cancelJump();
      else resize();
    });
    resize();
  }
  if (typeof requestAnimationFrame === 'function') {
    if (document.readyState === 'loading')
      document.addEventListener('DOMContentLoaded', bind, { once: true });
    else requestAnimationFrame(bind);
  }
  return { capture, restore, select, jump, resize, distance };
})();
