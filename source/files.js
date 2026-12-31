'use strict';
const { TextDecoder } = require('node:util');
const { MAX_FILE, PAGE_BYTES, requireThat, parts, digest } = require('./policy');
const changed = '文件已变化。请放弃旧预览，重新 read 并核对。';
const dirty = '有尚未保存的编辑，请先在远端确认版本。';
function makeFiles(v) {
  const ws = v.workspace;
  async function resolve(root, rel, dir, check, byteLimit = MAX_FILE) {
    const names = parts(rel);
    let uri = root;
    let st;
    requireThat(ws.workspaceFolders[0].uri.path.replace(/\/$/, '') === root.path, '工作区已变更。');
    for (let i = -1; i < names.length; i++) {
      check();
      if (i >= 0) uri = v.Uri.joinPath(uri, names[i]);
      requireThat(
        uri.scheme === root.scheme &&
          uri.authority === root.authority &&
          !uri.query &&
          !uri.fragment,
        '文件来源不匹配。',
      );
      st = await ws.fs.stat(uri);
      check();
      const isDir = dir || i < names.length - 1;
      requireThat(
        st.type === (isDir ? v.FileType.Directory : v.FileType.File),
        '跳过符号链接和特殊文件。',
      );
      if (!isDir)
        requireThat(
          st.size <= byteLimit,
          byteLimit === MAX_FILE ? '文件超过 2 MiB。' : '图片较大，请点击打开原图。',
        );
    }
    return { uri, st };
  }
  const health = (root, check) => resolve(root, undefined, true, check);
  function openDocument(uri) {
    return ws.textDocuments.find((d) => d.uri.toString() === uri.toString());
  }
  async function snapshot(root, rel, check) {
    const { uri, st } = await resolve(root, rel, false, check);
    requireThat(!openDocument(uri)?.isDirty, dirty);
    const raw = await ws.fs.readFile(uri);
    check();
    requireThat(raw.byteLength <= MAX_FILE && !raw.includes(0), '仅支持 2 MiB 以内的 UTF-8 文本。');
    const { st: end } = await resolve(root, rel, false, check);
    check();
    requireThat(
      end.type === v.FileType.File &&
        end.mtime === st.mtime &&
        end.size === raw.byteLength &&
        st.size === end.size,
      changed,
    );
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    } catch {
      throw Error('文件不是有效 UTF-8 文本。');
    }
    const doc = openDocument(uri);
    if (doc)
      requireThat(
        !doc.isDirty && doc.getText() === text,
        '编辑器内容与磁盘不一致。请先检查未保存内容和编码。',
      );
    return { text, revision: digest(raw), uri };
  }
  function page(snap, a) {
    const start = a.startLine ?? 1,
      max = a.lineCount ?? 200;
    const { text, revision } = snap;
    requireThat(!a.revision || a.revision === revision, changed);
    let index = 0,
      line = 1;
    while (line < start) {
      const nl = text.indexOf('\n', index);
      requireThat(nl >= 0, '起始行超出范围。');
      index = nl + 1;
      line++;
    }
    const from = index;
    let bytes = 0;
    while (index < text.length && line - start < max) {
      const nl = text.indexOf('\n', index);
      const next = nl < 0 ? text.length : nl + 1;
      const size = Buffer.byteLength(text.slice(index, next));
      if (bytes + size > PAGE_BYTES) {
        requireThat(bytes > 0, '该行超过 48 KiB。请使用较小的文本片段。');
        break;
      }
      bytes += size;
      index = next;
      line++;
    }
    return {
      path: a.path,
      revision,
      startLine: start,
      endLine: line - 1,
      text: text.slice(from, index),
      truncated: index < text.length,
      nextLine: index < text.length ? line : null,
    };
  }
  return { health, snapshot, page, resolve };
}
module.exports = { makeFiles };
