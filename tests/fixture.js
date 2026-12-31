'use strict';

const { URI, Utils } = require('vscode-uri');
const { EventEmitter } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function until(check) {
  for (let i = 0; i < 120; i++) {
    if (check()) return;
    await delay(10);
  }
  throw Error('timed out waiting for mocked event');
}
function mock(folder = 'demo') {
  const root = URI.from({
    scheme: 'vscode-remote',
    authority: 'tunnel+example',
    path: '/srv/example/' + folder,
  });
  const events = new EventEmitter();
  const subscribe = (id) => (fn) => {
    events.on(id, fn);
    return { dispose: () => events.off(id, fn) };
  };
  const state = {
    root,
    events,
    errors: [],
    infos: [],
    diffs: [],
    allow: true,
    choices: [],
    alerts: [],
    writes: 0,
    terminals: 0,
    disk: 'const n = 1;\n',
    entries: [
      ['src', 2],
      ['demo.js', 1],
      ['.env', 1],
      ['user.key', 1],
      ['sym', 65],
    ],
    commands: {},
    reads: 0,
    mtime: 1,
  };
  const doc = {
    getText: () => state.editorText ?? state.disk,
    isDirty: false,
    isClosed: false,
    version: 1,
    positionAt: (n) => n,
  };
  const editor = {
    document: doc,
    edit: async (cb) => {
      cb({
        replace: ({ from, to }, text) => {
          state.range = [from, to];
          state.editorText = doc.getText().slice(0, from) + text + doc.getText().slice(to);
          state.writes++;
          doc.version++;
          doc.isDirty = true;
        },
      });
      return true;
    },
  };
  state.doc = doc;
  const v = {
    env: { remoteName: 'tunnel' },
    Uri: {
      from: (o) => URI.from(o),
      file: (p) => URI.file(p),
      joinPath: (uri, ...p) => Utils.joinPath(uri, ...p),
    },
    FileType: { File: 1, Directory: 2 },
    StatusBarAlignment: { Left: 1 },
    Range: class {
      constructor(from, to) {
        this.from = from;
        this.to = to;
      }
    },
    workspace: {
      isTrusted: true,
      workspaceFolders: [{ uri: root }],
      textDocuments: [],
      registerTextDocumentContentProvider: (scheme, p) => {
        state.provider = p;
      },
      onDidChangeWorkspaceFolders: subscribe('change'),
      fs: {
        async stat(uri) {
          if (state.failStat) throw Error('offline');
          const file = uri.path.slice(root.path.length + 1);
          return {
            type: state.links?.includes(file)
              ? 66
              : file === '' || file === 'src'
                ? 2
                : file === 'sym'
                  ? 65
                  : 1,
            size: Buffer.byteLength(state.disk),
            mtime: state.mtime,
          };
        },
        async readDirectory() {
          return state.entries;
        },
        async readFile() {
          state.reads++;
          if (state.slowRead) await state.slowRead.promise;
          if (state.afterRead) state.afterRead();
          return Buffer.from(state.disk);
        },
      },
      async openTextDocument(uri) {
        doc.uri = uri;
        v.workspace.textDocuments = [doc];
        return doc;
      },
    },
    window: {
      createStatusBarItem() {
        return { show() {}, dispose() {} };
      },
      showInformationMessage: (msg, _options, first) => {
        state.infos.push(msg);
        return first;
      },
      showErrorMessage: (msg) => state.errors.push(msg),
      async showWarningMessage(msg, options, first, second) {
        state.alerts.push({ msg, options });
        if (state.answer) return state.answer(msg, first, second);
        return state.allow ? (msg.startsWith('允许本机') ? second : first) : undefined;
      },
      showTextDocument: async () => editor,
      createTerminal() {
        throw Error('A local terminal must never be opened');
      },
    },
    commands: {
      registerCommand: (id, fn) => {
        state.commands[id.split('.')[1]] = fn;
      },
      async executeCommand(name, left, right) {
        if (name === 'vscode.openFolder') {
          state.panel = { uri: left, options: right };
          return;
        }
        if (name !== 'vscode.diff') throw Error('unexpected command');
        state.diffs.push([left, right].map((x) => state.provider.provideTextDocumentContent(x)));
      },
    },
  };
  state.v = v;
  return state;
}
module.exports = { mock, until, deferred };
