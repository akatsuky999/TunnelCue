'use strict';
const c = require('node:crypto');
const runtime = require('./runtime.json');
const posix = require('node:path').posix;
const unsafe = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff\\]/u;
function validDir(dir) {
  return (
    typeof dir === 'string' &&
    dir.startsWith('/') &&
    !dir.endsWith('/') &&
    Buffer.byteLength(dir) < 4096 &&
    !unsafe.test(dir) &&
    posix.resolve(dir) === dir &&
    dir
      .split('/')
      .slice(1)
      .every((s) => s && !s.startsWith('.') && s.trim() === s && Buffer.byteLength(s) <= 255) &&
    !/^\/(?:dev|proc|sys)(?:\/|$)/.test(dir)
  );
}
function validIdentity({ host, user, dir, arch, os, version, binary, sandbox } = {}) {
  return (
    os === 'linux' &&
    version === runtime.version &&
    typeof arch === 'string' &&
    Object.hasOwn(runtime.linux, arch) &&
    binary === runtime.linux[arch].sha256 &&
    sandbox === runtime.linux[arch].bwrap.sha256 &&
    typeof host === 'string' &&
    /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,252}$/.test(host) &&
    typeof user === 'string' &&
    /^[a-zA-Z0-9_][a-zA-Z0-9_.@-]{0,126}\$?$/.test(user) &&
    validDir(dir)
  );
}
const command = '_tunnelcodex.transport.v1';
const random = () => c.randomBytes(20).toString('hex');
function ok(value, message) {
  if (!value) throw Error(message);
}
function sign(key, value) {
  return c.createHmac('sha256', key).update(JSON.stringify(value)).digest('hex');
}
function verify(key, value, tag) {
  ok(
    /^[a-f0-9]{64}$/.test(tag || '') &&
      c.timingSafeEqual(Buffer.from(sign(key, value), 'hex'), Buffer.from(tag, 'hex')),
    '通道认证失败。',
  );
}
module.exports = {
  command,
  random,
  ok,
  sign,
  verify,
  version: runtime.version,
  validDir,
  validIdentity,
  limit: 256 * 1024,
};
