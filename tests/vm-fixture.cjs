'use strict';
const assert = require('node:assert/strict');
const { createConnection } = require('node:net');
const { createInterface } = require('node:readline');
const { once } = require('node:events');
const { URI, Utils } = require('vscode-uri');
const { pinFor } = require('../source/servers');
const wire = require('../source/wire');
async function fixture(file, token) {
  const socket = createConnection(file);
  socket.setTimeout(60000, () => socket.destroy(Error('VM inactivity timeout')));
  await once(socket, 'connect');
  const lines = createInterface({ input: socket });
  const replies = new Map();
  let id = 0;
  const ready = new Promise((resolve, reject) => {
    lines.on('line', (line) => {
      if (!line.startsWith('TCX ')) return;
      const msg = JSON.parse(Buffer.from(line.slice(4), 'base64').toString());
      if (msg.ready) return resolve(msg.peer);
      const pending = replies.get(msg.id);
      if (!pending) return;
      replies.delete(msg.id);
      if (msg.error)
        pending.reject(
          Object.assign(Error(msg.error), {
            code: msg.code === 'ENOENT' ? 'FileNotFound' : msg.code,
          }),
        );
      else pending.resolve(msg.value);
    });
    socket.on('error', reject);
    socket.on('close', () => {
      const error = Error('VM channel closed');
      reject(error);
      for (const p of replies.values()) p.reject(error);
      replies.clear();
    });
  });
  function request(op, arg) {
    const data = Buffer.from(JSON.stringify({ id: ++id, op, arg }));
    assert(!data.includes(token));
    if (arg?.op === 'tx') {
      const body = Buffer.from(arg.arg, 'base64');
      assert(!body.includes(token));
      assert(!body.includes('ACCESS_TOKEN'));
      if (process.env.TC_TEST_TRACE)
        console.log(
          'mac → linux',
          body
            .toString()
            .split('\n')
            .filter(Boolean)
            .map((s) => JSON.parse(s).method),
        );
    }
    return new Promise((resolve, reject) => {
      replies.set(id, { resolve, reject });
      socket.write('TCX ' + data.toString('base64') + '\n');
    });
  }
  const peer = await ready;
  const root = URI.from({ scheme: 'vscode-remote', authority: 'tunnel+isolated', path: peer.dir });
  const pin = pinFor(root, peer);
  const v = {
    env: { remoteName: 'tunnel' },
    Uri: { joinPath: Utils.joinPath },
    FileType: { Directory: 2, File: 1 },
    workspace: {
      isTrusted: true,
      workspaceFolders: [{ uri: root }],
      textDocuments: [],
      fs: {
        stat: (uri) => request('stat', uri.path),
        readFile: async (uri) => Buffer.from(await request('read', uri.path), 'base64'),
      },
    },
    commands: {
      executeCommand(name, args) {
        assert.equal(name, wire.command);
        return request('command', args);
      },
    },
  };
  return {
    v,
    root,
    pin,
    close() {
      socket.end('exit\n');
    },
  };
}
module.exports = { fixture };
