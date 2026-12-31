'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { verifySyntax } = require('../scripts/syntax.mjs');

test('source audit rejects line and block comments across release source types', () => {
  const line = '/'.repeat(2) + ' example';
  const block = '/' + '* example *' + '/';
  const markup = '<!' + '-- example --' + '>';
  for (const [file, program] of [
    ['example.js', 'const x=1; ' + line],
    ['example.cjs', 'const x=' + block + '1;'],
    ['example.mjs', line + '\nexport const x=1;'],
    ['type.d.ts', block + '\nexport type Example = string;'],
    ['a.css', 'body { color:red; ' + block + ' }'],
    ['a.h', block + '\n#pragma once'],
    ['a.c', 'int i; ' + line],
    ['a.rs', 'fn f() {} ' + line],
    ['a.bazel', 'name = "test" # example'],
    ['a.toml', 'name = "sample" # example'],
    ['a.svg', '<svg>' + markup + '</svg>'],
    ['source/view.js', 'const template = ' + JSON.stringify(markup) + ';'],
  ])
    assert.throws(() => verifySyntax(file, program), /Source comment/, file);
});

test('source audit preserves URLs, regexes, DOM content, native directives and Bazel labels', () => {
  for (const [file, program] of [
    ['link.js', "const x='https://example.org';"],
    ['match.cjs', 'const re = /https?:\\/\\//;'],
    ['text.css', 'a::after { content:"https://example.org"; }'],
    ['a.h', '#define VALUE 42'],
    ['a.rs', '#[cfg(unix)] fn run() {}'],
    ['a.bazel', 'load("//:defs.bzl", "test")'],
    ['a.toml', 'name = "x#y"'],
    ['icon.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>'],
    ['settings.json', '{"value":"https://example.org"}'],
  ])
    assert.doesNotThrow(() => verifySyntax(file, program), file);
});
