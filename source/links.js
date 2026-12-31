'use strict';
const marked = require('./marked');
const { parts, requireThat: ok } = require('./policy');
const links = new WeakMap();
const unsafe = /[\\\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/u;
const raster = /\.(?:png|jpe?g|webp|gif)$/i;
const previewLimit = 6 * 1024 * 1024;

function lookup(row, index) {
  ok(
    row?.kind === 'assistant' &&
      row.complete &&
      row.phase !== 'commentary' &&
      Number.isSafeInteger(index) &&
      index >= 0,
    '链接已过期。',
  );
  if (!links.has(row)) {
    const refs = [];
    marked.walkTokens(marked.lexer(row.text, { gfm: true, breaks: true }), (t) => {
      if (t.type === 'link' || t.type === 'image')
        refs.push({ href: t.href, image: t.type === 'image' });
    });
    links.set(row, refs);
  }
  const ref = links.get(row)[index];
  ok(ref, '找不到原始链接。');
  return ref;
}
function decode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    throw Error('链接编码无效。');
  }
}
function parse(root, href) {
  ok(
    typeof href === 'string' && href.length > 0 && href.length <= 8192 && !unsafe.test(href),
    '链接无效。',
  );
  let raw = href.trim().replaceAll('&amp;', '&');
  if (/^https?:\/\/[^/\s]/i.test(raw)) {
    const url = new URL(raw);
    ok(
      !url.username && !url.password && !/%(?:00|0d|0a)/i.test(raw),
      '网址含身份信息或控制字符，已拒绝。',
    );
    return { external: url.href };
  }
  const remote = /^vscode-remote:\/\/([^/]+)(\/.*)$/i.exec(raw);
  if (remote) {
    ok(decode(remote[1]) === root.authority, '不能打开其他远程连接中的文件。');
    raw = remote[2];
  } else if (/^file:\/\/\//i.test(raw)) raw = raw.slice(7);
  else if (/^(?:sandbox|file):\/(?!\/)/i.test(raw)) raw = raw.slice(raw.indexOf(':') + 1);
  else ok(!/^[a-z][a-z\d+.-]*:/i.test(raw.replace(/:\d+(?::\d+)?$/, '')), '不支持此链接类型。');
  const loc = /(?:#L(\d+)(?:(?:C|:)(\d+))?(?:-L?(\d+)(?:(?:C|:)(\d+))?)?|:(\d+)(?::(\d+))?)$/i.exec(
    raw,
  );
  if (loc) raw = raw.slice(0, loc.index);
  ok(!/[?#]/.test(raw), '文件链接的行号格式无效。');
  let path = decode(raw);
  ok(
    !unsafe.test(path) && !path.startsWith('//') && !/^[a-z][a-z\d+.-]*:/i.test(path),
    '文件路径无效。',
  );
  if (path.startsWith('/')) {
    ok(
      path.startsWith(root.path + '/'),
      '文件不在当前远端工作区内。请让 Codex 提供项目中的真实路径。',
    );
    path = path.slice(root.path.length + 1);
  }
  path = path.replace(/^(?:\.\/)+/, '');
  parts(path);
  return {
    path,
    line: Number(loc?.[1] || loc?.[5]) || 0,
    column: Number(loc?.[2] || loc?.[6]) || 1,
    end: Number(loc?.[3]) || 0,
    endColumn: Number(loc?.[4]) || 0,
  };
}
function selection(v, doc, loc) {
  if (!loc.line) return undefined;
  const line = Math.max(0, Math.min(loc.line - 1, doc.lineCount - 1));
  const col = Math.min(loc.column - 1, doc.lineAt(line).text.length);
  const last = loc.end ? Math.max(line, Math.min(loc.end - 1, doc.lineCount - 1)) : line;
  const lastLen = doc.lineAt(last).text.length;
  const end = loc.end ? Math.min(lastLen, loc.endColumn || lastLen) : col;
  return new v.Range(line, col, last, last === line ? Math.max(col, end) : end);
}
function mime(b) {
  if (b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png';
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return 'jpeg';
  if (/^GIF8[79]a$/.test(b.toString('ascii', 0, 6))) return 'gif';
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}
async function follow(v, files, root, row, index, guard, preview = false) {
  guard();
  const ref = lookup(row, index);
  const loc = parse(root, ref.href);
  if (preview)
    ok(
      ref.image && !loc.external && raster.test(loc.path) && index < 64,
      '请点击链接在编辑器查看。',
    );
  if (loc.external) {
    const yes = '在浏览器打开';
    if (
      (await v.window.showWarningMessage(
        '打开外部链接？',
        { modal: true, detail: loc.external },
        yes,
      )) !== yes
    )
      return;
    guard();
    ok(await v.env.openExternal(v.Uri.parse(loc.external, true)), '浏览器未能打开此链接。');
    return;
  }
  const { uri, st } = await files.resolve(
    root,
    loc.path,
    false,
    guard,
    preview ? previewLimit : Infinity,
  );
  guard();
  if (preview) {
    const bytes = Buffer.from(await v.workspace.fs.readFile(uri));
    guard();
    const type = mime(bytes);
    ok(
      type && bytes.length === st.size && bytes.length <= previewLimit,
      '图片预览不可用，请点击打开原图。',
    );
    return 'data:image/' + type + ';base64,' + bytes.toString('base64');
  }
  const options = { preview: true, preserveFocus: true };
  if (!loc.line || raster.test(loc.path)) {
    await v.commands.executeCommand('vscode.open', uri, options);
    return;
  }
  const doc = await v.workspace.openTextDocument(uri);
  guard();
  await v.window.showTextDocument(doc, { ...options, selection: selection(v, doc, loc) });
}
module.exports = { parse, lookup, follow };
