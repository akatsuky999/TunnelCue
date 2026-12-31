'use strict';

const { constants, promises: fs } = require('node:fs');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { promisify } = require('node:util');
const zlib = require('node:zlib');
const { requireThat: check, digest } = require('./policy');
const { PROVIDER, NAME } = require('./oauth');
const { supportedWriter } = require('./runtime');
const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);
const limit = 128 * 1024 * 1024;
const invalid = '官方会话记录未通过完整性或归属校验，已停止恢复。';
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const pattern =
  /^sessions\/\d{4}\/\d\d\/\d\d\/rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-([\da-f-]+)\.jsonl$/;
function validateName(name, thread) {
  check(
    typeof name === 'string' &&
      typeof thread === 'string' &&
      uuid.test(thread) &&
      pattern.exec(name)?.[1] === thread,
    invalid,
  );
}
function metadata(data, thread) {
  const end = data.indexOf(10);
  check(end > 0 && end <= 4 * 1024 * 1024, invalid);
  let row;
  try {
    row = JSON.parse(data.toString('utf8', 0, end));
  } catch {
    throw Error(invalid);
  }
  const m = row?.payload;
  check(
    row?.type === 'session_meta' &&
      m?.id === thread &&
      m.session_id === thread &&
      (m.originator === NAME || m.originator === 'TunnelCodex') &&
      m.model_provider === PROVIDER &&
      supportedWriter(m.cli_version) &&
      !m.parent_thread_id &&
      !m.forked_from_id,
    invalid,
  );
  return m.cli_version;
}
function completed(data, turn) {
  let end = data.lastIndexOf(10);
  while (end > 0) {
    const prev = data.lastIndexOf(10, end - 1);
    const row = data.subarray(prev + 1, end);
    if (
      row.includes('"event_msg"') &&
      (row.includes('"task_complete"') || row.includes('"turn_aborted"'))
    ) {
      let x;
      try {
        x = JSON.parse(row.toString('utf8'));
      } catch {
        throw Error(invalid);
      }
      if (
        x.type === 'event_msg' &&
        ['task_complete', 'turn_aborted'].includes(x.payload?.type) &&
        x.payload.turn_id === turn
      )
        return data.subarray(0, end + 1);
    }
    end = prev;
  }
  return null;
}
async function read(file, last) {
  const fd = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await fd.stat({ bigint: true });
    check(
      st.isFile() &&
        st.uid === BigInt(process.getuid()) &&
        st.nlink === 1n &&
        (await fs.realpath(file)) === file,
      invalid,
    );
    if (st.size > limit)
      throw Object.assign(Error('单个官方会话记录超过 128 MiB。请开启新对话，旧备份已保留。'), {
        nativeBytes: Number(st.size),
      });
    const stamp = [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':');
    if (stamp === last.stamp) return null;
    const bytes = Buffer.alloc(Number(st.size));
    let at = 0;
    while (at < bytes.length) {
      const { bytesRead } = await fd.read(bytes, at, bytes.length - at, at);
      if (!bytesRead) break;
      at += bytesRead;
    }
    last.stamp = at === bytes.length ? stamp : null;
    return bytes.subarray(0, at);
  } finally {
    await fd.close();
  }
}
async function capture({ home, file, thread, turn, hasCredential }) {
  check(typeof file === 'string' && path.isAbsolute(file) && uuid.test(turn), invalid);
  const name = path.relative(home, file);
  validateName(name, thread);
  check(path.join(home, name) === file, invalid);
  const last = {};
  for (const delay of [0, 20, 50, 100, 200, 350, 500, 800, 1000]) {
    if (delay) await wait(delay);
    let buf;
    try {
      buf = await read(file, last);
      if (!buf) continue;
    } catch (e) {
      if (e.code === 'ENOENT') continue;
      throw e;
    }
    const data = completed(buf, turn);
    if (!data) continue;
    const pin = metadata(data, thread);
    check(!hasCredential(data), '会话可能包含授权信息，已暂停保存。');
    return {
      format: 'codex-native-1',
      thread,
      turn,
      name,
      pin,
      checksum: digest(data),
      bytes: data.length,
      rollout: (await gzip(data, { level: 2 })).toString('base64'),
    };
  }
  throw Error('官方会话尚未写入当前轮次，未覆盖已有备份。');
}
async function measure(home, file, thread) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return;
  validateName(path.relative(home, file), thread);
  const st = await fs.lstat(file);
  check(
    st.isFile() &&
      st.uid === process.getuid() &&
      st.nlink === 1 &&
      (await fs.realpath(file)) === file,
    invalid,
  );
  return st.size;
}
async function unpack(saved, hasCredential) {
  check(
    saved?.format === 'codex-native-1' &&
      supportedWriter(saved.pin) &&
      uuid.test(saved.turn) &&
      typeof saved.rollout === 'string' &&
      saved.rollout.length < 2 * limit,
    invalid,
  );
  validateName(saved.name, saved.thread);
  let data;
  try {
    data = await gunzip(Buffer.from(saved.rollout, 'base64'), { maxOutputLength: limit });
  } catch {
    throw Error(invalid);
  }
  check(
    digest(data) === saved.checksum &&
      !hasCredential(data) &&
      completed(data, saved.turn)?.length === data.length,
    invalid,
  );
  check(metadata(data, saved.thread) === saved.pin, invalid);
  return data;
}
async function verify(saved) {
  return (await unpack(saved, () => false)).length;
}
async function restore(home, saved, hasCredential) {
  const data = await unpack(saved, hasCredential);
  const file = path.join(home, saved.name);
  let sub = home;
  check((await fs.realpath(home)) === home, invalid);
  for (const part of path.dirname(saved.name).split('/')) {
    sub = path.join(sub, part);
    try {
      await fs.mkdir(sub, { mode: 0o700 });
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    check((await fs.lstat(sub)).isDirectory() && (await fs.realpath(sub)) === sub, invalid);
  }
  await fs.writeFile(file, data, { mode: 0o600, flag: 'wx' });
  return file;
}
module.exports = { capture, restore, measure, verify };
