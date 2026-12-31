import { strict as assert } from 'node:assert';
import { extname } from 'node:path';
import { parsers } from 'prettier/plugins/babel';

const js = new Set(['.js', '.mjs', '.cjs', '.ts']);
const native = new Set(['.c', '.h', '.rs']);
const quoted = /"(?:\\[\s\S]|[^\\"])*"|'(?:\\[\s\S]|[^\\'])*'/g;

export function verifySyntax(file, text) {
  const suffix = extname(file);
  const error = 'Source comment in ' + file;
  if (js.has(suffix)) {
    const parser = suffix === '.ts' ? parsers['babel-ts'] : parsers.babel;
    const tree = parser.parse(text, {});
    assert.equal(tree.comments.length, 0, error);
    if (file.endsWith('/view.js')) assert(!text.includes('<!--'), error);
    return;
  }
  if (suffix === '.css') assert(!/\/\*/.test(text.replace(quoted, '')), error);
  if (suffix === '.svg' || suffix === '.html') assert(!text.includes('<!--'), error);
  if (native.has(suffix)) assert(!/\/[/*]/.test(text.replace(quoted, '')), error);
  if (suffix === '.toml' || suffix === '.bazel')
    assert(!text.replace(quoted, '').includes('#'), error);
  if (suffix === '.json') JSON.parse(text);
}
