'use strict';
const assert = require('node:assert/strict'),
  { test } = require('node:test');
const vm = require('node:vm');
const { html } = require('../source/view');
function harness() {
  const markup = html();
  class Element {
    constructor(tag) {
      this.tag = tag;
      this.dataset = {};
      this.style = {};
      this.children = [];
      this.classList = { toggle: () => {} };
      this.value = '';
    }
    appendChild(x) {
      x.parent = this;
      this.children.push(x);
    }
    append(...xs) {
      xs.forEach((x) => this.appendChild(x));
    }
    replaceChildren(...xs) {
      this.children = [];
      this.append(...xs);
    }
    setAttribute(k, v) {
      this[k] = v;
    }
    focus() {}
    replaceWith(next) {
      this.parent.children[this.parent.children.indexOf(this)] = next;
      next.parent = this.parent;
    }
    all() {
      return [this, ...this.children.flatMap((e) => e.all())];
    }
  }
  const elements = Object.fromEntries(
    [...markup.matchAll(/<(\w+) id="([^"]+)"/g)].map(([, tag, id]) => [id, new Element(tag)]),
  );
  const sent = [];
  const env = {
    acquireVsCodeApi: () => ({ postMessage: (m) => sent.push(m) }),
    setInterval() {},
    clearTimeout() {},
    setTimeout() {},
    crypto: require('node:crypto'),
    document: {
      addEventListener() {},
      createElementNS: (_ns, t) => new Element(t),
      getElementById: (id) => elements[id],
      createElement: (t) => new Element(t),
      createTextNode: (text) => Object.assign(new Element('#text'), { textContent: text }),
      querySelectorAll: () => [],
      body: new Element('body'),
    },
    Option: Element,
    window: {
      addEventListener: (n, f) => {
        env[n] = f;
      },
    },
  };
  vm.createContext(env);
  for (const script of markup.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g))
    vm.runInContext(script[1], env, { timeout: 2000 });
  function state(items, other = {}) {
    env.message({
      data: {
        type: 'state',
        id: 't',
        phase: 'ready',
        autoRead: true,
        project: '/demo',
        models: [],
        items,
        ...other,
      },
    });
  }
  return { ...elements, sent, state };
}
test('packaged webview renders real GFM tables, headings, code and status badges', () => {
  const h = harness();
  assert.equal(h.sent[0].type, 'ready');
  h.state([
    {
      kind: 'assistant',
      text: '### Status\n\n|job|state|\n|---|---|\n|777|RUNNING|\n\n```py\nprint(42)\n```',
    },
  ]);
  const all = h.messages.all();
  assert.ok(all.some((e) => e.tag === 'table'));
  assert.ok(all.some((e) => e.className === 'badge running'));
  assert.ok(all.some((e) => e.tag === 'pre' && e.textContent === 'print(42)'));
  assert.ok(all.some((e) => e.tag === 'h3'));
  assert.equal(h.mode.textContent, '请求批准');
});
test('markdown cannot inject action controls, HTML, command URIs or remote images', () => {
  const h = harness();
  h.state([
    {
      kind: 'assistant',
      text: '[run](command:unsafe) ![remote](https://example.org/img)\n\n<img src=x onerror=evil()>\n<button id="approve">yes</button>',
    },
  ]);
  assert.equal(
    h.messages.all().filter((e) => ['img', 'a', 'iframe', 'script'].includes(e.tag)).length,
    0,
  );
  assert.equal(
    h.messages.all().filter((e) => e.tag === 'button' && e.className !== 'copy').length,
    0,
  );
});
test('batch approval shows original and replacement text safely', () => {
  const h = harness();
  h.state([], {
    phase: 'running',
    approval: {
      id: 'q',
      root: '/demo',
      label: 'edit',
      changes: [{ path: 'test.js', edits: [{ line: 2, before: 'old', after: '<img src=x>' }] }],
    },
  });
  assert.equal(h.pending.hidden, false);
  assert.ok(h.scope.all().some((e) => e.tag === 'pre' && e.textContent === '+ <img src=x>'));
  h.reject.onclick();
  assert.equal(h.sent.at(-1).accept, false);
  assert.equal(h.sent.at(-1).id, 'q');
});
