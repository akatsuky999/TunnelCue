'use strict';
const { createDeflateRaw } = require('node:zlib');
const { pipeline } = require('node:stream/promises');
const { setImmediate: yieldLoop } = require('node:timers/promises');
const BLOCK = 128 * 1024;
function staged(value) {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(staged);
  const copy = { ...value };
  for (const key of Object.keys(copy)) {
    if (copy[key] && typeof copy[key] === 'object') copy[key] = staged(copy[key]);
  }
  return copy;
}
function large(row) {
  let bytes = row.native?.rollout?.length || 0;
  if (bytes >= BLOCK * 4) return true;
  if (!Array.isArray(row.items)) return false;
  for (const item of row.items) {
    bytes +=
      (item?.text?.length || 0) +
      (item?.output?.length || 0) +
      (item?.body?.length || 0) +
      (item?.command?.length || 0);
    if (bytes >= BLOCK * 4) return true;
  }
  return false;
}
function checkBytes(bytes, max) {
  if (bytes > max)
    throw Object.assign(Error('对话超过 256 MiB，未截断或覆盖原历史，请新建对话。'), {
      recordBytes: bytes,
    });
}
function* pieces(row) {
  const rest = { ...row };
  const entries = Array.isArray(rest.items) ? rest.items : null;
  const payload = typeof rest.native?.rollout === 'string' ? rest.native : null;
  if (entries) delete rest.items;
  if (payload) delete rest.native;
  yield JSON.stringify(rest).slice(0, -1);
  if (entries) {
    yield ',"items":[';
    for (let i = 0; i < entries.length; i++) {
      if (i) yield ',';
      yield JSON.stringify(entries[i]) ?? 'null';
    }
    yield ']';
  }
  if (payload) {
    const { rollout, ...meta } = payload;
    const header = JSON.stringify(meta);
    yield ',"native":' + header.slice(0, -1) + (header === '{}' ? '' : ',') + '"rollout":"';
    for (let i = 0; i < rollout.length; i += BLOCK) {
      const text = rollout.slice(i, i + BLOCK);
      yield /^[A-Za-z0-9+/=]*$/.test(text) ? text : JSON.stringify(text).slice(1, -1);
    }
    yield '"}';
  }
  yield '}';
}
async function encode(row, cipher, max) {
  let bytes = 0;
  const body = [];
  async function* chunks() {
    let queue = [],
      size = 0,
      since = performance.now();
    for (const text of pieces(row)) {
      queue.push(text);
      size += text.length;
      const now = performance.now();
      if (size >= BLOCK || now - since > 4) {
        const buf = Buffer.from(queue.join(''));
        checkBytes((bytes += buf.length), max);
        yield buf;
        size = 0;
        queue = [];
        if (now - since > 4) {
          await yieldLoop();
          since = performance.now();
        }
      }
    }
    if (size) {
      const buf = Buffer.from(queue.join(''));
      checkBytes((bytes += buf.length), max);
      yield buf;
    }
  }
  await pipeline(
    chunks(),
    createDeflateRaw({ level: 1, chunkSize: BLOCK }),
    cipher,
    async (stream) => {
      for await (const chunk of stream) body.push(chunk);
    },
  );
  return { bytes, body };
}
module.exports = { large, staged, checkBytes, encode };
