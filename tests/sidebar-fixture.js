'use strict';
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const { mock } = require('./fixture');
const { choices } = require('../source/runtime');

function setup(t, local = false, opts = {}) {
  const m = mock();
  m.agents = [];
  m.disk = 'README\nSecond\n';
  if (local) m.v.workspace.workspaceFolders = [{ uri: m.root.with({ scheme: 'file' }) }];
  const store = new Map([['tunnelCodex.project', m.root.path + '/monitor']]);
  const fs = require('node:fs'),
    path = require('node:path');
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tcx-ui-'));
  const { storageKey, pinFor } = require('../source/servers');
  const runtime = require('../source/runtime.json');
  m.peer = {
    host: 'worker.example.invalid',
    user: 'tester',
    dir: m.root.path,
    os: 'linux',
    arch: 'x64',
    binary: runtime.linux.x64.sha256,
    sandbox: runtime.linux.x64.bwrap.sha256,
    version: runtime.version,
  };
  m.store = store;
  if (!local && !opts.unbound) store.set(storageKey(m.root), pinFor(m.root, m.peer));
  const keys = opts.keys || new Map(),
    subscriptions = [];
  m.eventsSent = [];
  const webview = {
    onDidReceiveMessage(fn) {
      m.recv = fn;
      return { dispose() {} };
    },
    async postMessage(msg) {
      m.eventsSent.push(structuredClone(msg));
      if (msg.type === 'patch') m.incremental = true;
      if (msg.type === 'patch') {
        const prev = m.state;
        if (!prev || prev.id !== msg.id || msg.base !== prev.seq)
          throw Error('stale fixture patch');
        const { keep, retain, ...next } = structuredClone(msg);
        next.type = 'state';
        for (const k of retain || []) next[k] = prev[k];
        next.items = prev.items.slice(0, keep).concat(next.items);
        m.state = next;
      }
      if (msg.type === 'delta' && m.incremental) {
        const row = m.state?.items.findLast((x) => x.id === msg.id);
        if (row) row.text += msg.delta;
        m.state.seq = msg.seq;
      }
      if (msg.type === 'ack') m.ack = msg;
      else if (msg.type === 'state') m.state = structuredClone(msg);
    },
  };
  m.view = {
    webview,
    visible: true,
    onDidChangeVisibility(fn) {
      m.visibility = fn;
      return { dispose() {} };
    },
    onDidDispose() {},
  };
  m.v.window.registerWebviewViewProvider = (id, p, o) => {
    m.providerView = p;
    m.options = o;
  };
  m.v.commands.executeCommand = async (cmd, key, value) => {
    if (cmd === 'setContext') {
      if (key === 'tunnelCodex.available') m.available = value;
      if (key === 'tunnelCodex.configured') m.configured = value;
      return;
    }
    if (cmd === 'tunnelCodex.chat.focus') return;
    throw Error('unplanned command ' + cmd);
  };
  class Agent {
    constructor({ authorize, event, root, prepareProfile, saved, pin }) {
      this.pin = pin;
      m.agents.push(this);
      this.saved = saved;
      this.grant = opts.credential?.grant;
      m.agent = this;
      this.prepareProfile = prepareProfile;
      this.profiles = new Map();
      this.authorize = authorize;
      this.root = root;
      this.permissions = new Map();

      this.channel = { info: { host: pin?.host, user: pin?.user } };
      this.event = event;
      this.child = new EventEmitter();
    }
    async startThread(id, chosen) {
      this.thread = this.saved?.thread || 'thread-' + m.agents.length;
      this.permissions.set(this.thread, 'ask');
      this.profiles.set(
        this.thread,
        this.prepareProfile(m.modelInfo?.models || [{ id: 'm', efforts: ['low'] }], chosen),
      );
      return { model: this.profiles.get(this.thread).model };
    }
    async snapshot() {
      if (opts.capture) return opts.capture(this);
      return {
        thread: this.thread,
        host: this.channel.info.host,
        rollout: this.prompt?.[0] || 'test',
      };
    }
    async setPermission(mode) {
      this.permissions.set(this.thread, mode);
    }
    async rpc(method, args) {
      this.lastRPC = { method, args };
    }
    async steer(text, images) {
      this.steered = { text, images };
    }
    done() {
      this.active = null;
      this.event('done', { status: 'completed' });
    }
    async open() {
      if (opts.open) return opts.open(this, m);
      await this.startThread();
      return (
        m.modelInfo || {
          models: [{ id: 'm', efforts: ['low', 'high'], effort: 'low' }],
          model: 'm',
        }
      );
    }
    async ask(text, model, effort, images, mode, beforeStart, idleTimeout) {
      beforeStart?.();
      this.idleTimeout = idleTimeout;
      this.lastMode = mode;
      this.images = images;
      this.active = new AbortController();
      this.prompt = [text, model, effort];
    }
    interrupt() {
      this.active.abort();
      this.active = null;
      this.event('done', { status: 'interrupted' });
    }
    close() {
      this.active?.abort();
      this.child.emit('close');
      this.closed = true;
    }
  }
  const k = require.resolve('../source/extension');
  delete require.cache[k];
  const load = Module._load;
  try {
    Module._load = function (name, ...args) {
      if (name === './conversations' && opts.base) {
        const api = require('../source/conversations');
        return {
          ...api,
          Library: class extends api.Library {
            constructor(...args) {
              super(...args, opts.base);
            }
          },
        };
      }
      if (name === 'vscode') return m.v;
      if (name === './account')
        return {
          Account: class {
            constructor(v, ctx, changed) {
              this.state = 'confirmed';
              this.changed = changed;
              this.grant = opts.credential?.grant;
              if (opts.base) this.historyIdentity = opts.identity || ['synthetic-user', 'demo'];
            }
            async sync() {
              this.changed(false);
            }
            async access() {
              return opts.credential || {};
            }
          },
        };
      if (name === './oauth') return { catalog: async () => [] };
      if (name === './agent') return { Agent };
      if (name === './runtime') return { findCLI: () => 'test', choices };
      return load.call(this, name, ...args);
    };
    m.ext = require(k);
  } finally {
    Module._load = load;
  }
  m.api = m.ext.activate({
    subscriptions,
    globalStorageUri: { fsPath: tmp },
    secrets: { get: (key) => keys.get(key), store: (key, value) => keys.set(key, value) },
    globalState: {
      keys: () => Array.from(store.keys()),
      get: (k) => store.get(k),
      update: (k, v) => store.set(k, v),
    },
    workspaceState: { get: (k) => store.get(k), update: (k, x) => store.set(k, x) },
  });
  t.after(() => {
    m.ext.deactivate();
    subscriptions.forEach((x) => x?.dispose?.());
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  m.providerView.resolveWebviewView(m.view);
  m.send = (type, args = {}) =>
    m.recv({ type, session: m.state?.id, contextId: m.state?.contextId, ...args });
  m.send('ready');
  m.ask = () => m.send('ask', { text: 'Hello' });
  return m;
}

module.exports = { setup };
