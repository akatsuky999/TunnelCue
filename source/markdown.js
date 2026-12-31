'use strict';
function node(tag, cls, content) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (content !== undefined) el.textContent = content;
  return el;
}
function copyControl(value, label = '复制') {
  const button = node('button', 'copy', label);
  button.title = label;
  button.setAttribute('aria-label', label);
  const sync = () => {
    button.replaceChildren(icon('copy'));
    if (label !== '复制回复') button.appendChild(node('span', '', label));
  };
  sync();
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(value);
      button.textContent = '已复制';
    } catch {
      button.textContent = '请选中复制';
    }
    clearTimeout(button.feedback);
    button.feedback = setTimeout(sync, 1400);
  };
  return button;
}
const inlinePreviews = new Map();
function displayPreview(msg) {
  if (msg.session !== state.id) return;
  const key = JSON.stringify([msg.session, msg.id, msg.index]);
  const el = inlinePreviews.get(key);
  inlinePreviews.delete(key);
  if (
    !el?.isConnected ||
    typeof msg.data !== 'string' ||
    !/^data:image\/(?:png|jpeg|webp|gif);base64,/.test(msg.data)
  )
    return;
  const img = node('img', 'resultImage');
  img.alt = el.textContent || '图片';
  img.decoding = 'async';
  img.onload = () => {
    if (!el.isConnected) return;
    const point = viewport.capture();
    el.replaceChildren(img);
    viewport.restore(point);
  };
  img.src = msg.data;
}
function formatted(target, content, item) {
  const indices = new WeakMap();
  let previews = 0;
  function referenceToken(el, t) {
    const index = indices.get(t);
    if (
      !Number.isInteger(index) ||
      !t.href ||
      /^(?!(?:https?|file|vscode-remote|sandbox):)[a-z][a-z\d+.-]*:(?!\d+(?::\d+)?$)/i.test(t.href)
    )
      return;
    el.className = 'ref';
    el.title = t.href;
    el.setAttribute('role', 'link');
    el.tabIndex = 0;
    const session = state.id,
      id = item.id;
    el.onclick = () => {
      if (state.id === session) post('openLink', { id, index });
    };
    el.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        el.onclick();
      }
    };
    const image = t.type === 'image' ? t : t.tokens?.find((x) => x.type === 'image');
    if (
      !image ||
      /^https?:|^\/\//i.test(image.href) ||
      !/\.(?:png|jpe?g|webp|gif)$/i.test(image.href) ||
      previews++ >= 3
    )
      return;
    const imgIndex = indices.get(image);
    if (!Number.isInteger(imgIndex) || imgIndex >= 64) return;
    const key = JSON.stringify([session, id, imgIndex]);
    const requested = inlinePreviews.has(key);
    inlinePreviews.set(key, el);
    if (inlinePreviews.size > 32) inlinePreviews.delete(inlinePreviews.keys().next().value);
    if (!requested) post('previewImage', { id, index: imgIndex });
  }
  function draw(parent, tokens, depth = 0) {
    if (depth > 28) throw Error('Too deeply nested');
    for (const t of tokens) {
      const child = (tag, cls, body) => {
        const el = node(tag, cls, body);
        parent.appendChild(el);
        return el;
      };
      const inner = (tag, cls) => draw(child(tag, cls), t.tokens || [], depth + 1);
      switch (t.type) {
        case 'space':
          break;
        case 'hr':
          child('hr');
          break;
        case 'heading':
          inner('h' + Math.min(6, Math.max(1, t.depth)));
          break;
        case 'paragraph':
          inner('p');
          break;
        case 'blockquote':
          inner('blockquote');
          break;
        case 'list': {
          const list = child(t.ordered ? 'ol' : 'ul');
          if (t.ordered) list.start = t.start;
          for (const item of t.items) {
            const li = node('li');
            list.appendChild(li);
            if (item.task) li.appendChild(node('span', 'task', item.checked ? '✓ ' : '○ '));
            draw(li, item.tokens, depth + 1);
          }
          break;
        }
        case 'table': {
          const wrap = child('div', 'tableWrap');
          const table = node('table');
          wrap.appendChild(table);
          const section = (tag, rows) => {
            const part = node(tag);
            table.appendChild(part);
            for (const cells of rows) {
              const tr = node('tr');
              part.appendChild(tr);
              for (const cell of cells) {
                const el = node(tag === 'thead' ? 'th' : 'td');
                tr.appendChild(el);
                const plain = cell.text.trim().replaceAll('`', '');
                if (/^(RUNNING|COMPLETED|PENDING|FAILED|CANCELLED|TIMEOUT)$/i.test(plain)) {
                  el.appendChild(node('span', 'badge ' + plain.toLowerCase(), plain));
                } else draw(el, cell.tokens, depth + 1);
              }
            }
          };
          section('thead', [t.header]);
          section('tbody', t.rows);
          break;
        }
        case 'code': {
          const box = child('div', 'codebox'),
            head = node('div', 'codebar');
          head.append(node('span', '', t.lang?.split(' ')[0] || '代码'), copyControl(t.text));
          box.append(head, node('pre', '', t.text));
          break;
        }
        case 'codespan':
          child('code', '', t.text);
          break;
        case 'br':
          child('br');
          break;
        case 'strong':
        case 'em':
        case 'del':
          inner(t.type);
          break;
        case 'link':
        case 'image': {
          const el = child('span');
          const img = t.type === 'link' && t.tokens?.find((x) => x.type === 'image');
          if (img) el.textContent = img.text || '图片';
          else if (t.type === 'image' || !t.tokens?.length)
            el.textContent = t.text || t.href || '图片';
          else draw(el, t.tokens, depth + 1);
          referenceToken(el, t);
          break;
        }
        case 'text':
          if (t.tokens) {
            draw(parent, t.tokens, depth + 1);
            break;
          }
        default:
          parent.appendChild(document.createTextNode(t.text || t.raw || ''));
      }
    }
  }
  try {
    const tokens = marked.lexer(content, { gfm: true, breaks: true });
    if (item?.id && item.complete) {
      let i = 0;
      marked.walkTokens(tokens, (t) => {
        if (t.type === 'link' || t.type === 'image') indices.set(t, i++);
      });
    }
    draw(target, tokens);
  } catch {
    target.replaceChildren(node('div', 'plaintext', content));
  }
}
function approval(a) {
  const area = $('scope');
  area.replaceChildren(node('div', 'scopePath', a.root));
  if (a.body) area.appendChild(node('pre', 'raw', a.body));
  if (a.changes)
    for (const file of a.changes) {
      const box = node('details', 'change');
      box.open = true;
      box.appendChild(node('summary', '', file.path + (file.fresh ? ' · 新文件' : '')));
      for (const diff of file.edits) {
        box.appendChild(node('div', 'lineno', 'L' + diff.line));
        for (const [type, sign] of [
          ['before', '− '],
          ['after', '+ '],
        ]) {
          if (diff[type])
            box.appendChild(
              node(
                'pre',
                type,
                diff[type]
                  .split('\n')
                  .map((l) => sign + l)
                  .join('\n'),
              ),
            );
        }
      }
      area.appendChild(box);
    }
  text('action', a.label);
  text('hint', a.hint);
  text('approve', a.confirm);
  $('approve').classList.toggle('risk', !!a.risk);
  area.scrollTop = 0;
}
