'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { supportedWriter, supportsProtocol } = require('../source/runtime');

test('native writer identity accepts newer releases, never free-form CLI output', () => {
  for (const name of ['0.179.0-alpha.5.1', '0.179.0', '0.180.1', '1.0.0-rc.2'])
    assert.equal(supportedWriter(name), true);
  for (const name of [null, 179, '', '0.178.2', '0.179.0\n', '0.179.0-rc', '0.179.0 /tmp', '1.1'])
    assert.equal(supportedWriter(name), false);
});

function schema() {
  const list = (names) => ({
    oneOf: names.split(' ').map((name) => ({ properties: { method: { enum: [name] } } })),
  });
  const requests = list(
    'initialize environment/info environment/status model/list thread/start thread/resume ' +
      'thread/read thread/settings/update thread/compact/start turn/start turn/steer turn/interrupt',
  );
  const props = Object.fromEntries(
    (
      'clientInfo capabilities environmentId modelProvider allowProviderModelFallback ephemeral ' +
      'approvalPolicy sandbox developerInstructions threadId runtimeWorkspaceRoots excludeTurns ' +
      'includeTurns sandboxPolicy input expectedTurnId turnId'
    )
      .split(' ')
      .map((k) => [k, {}]),
  );
  requests.definitions = {
    Env: { properties: { cwd: {}, environmentId: {}, runtimeWorkspaceRoots: {} } },
    Params: { properties: { ...props, environments: { items: { $ref: '#/definitions/Env' } } } },
  };
  for (const row of requests.oneOf) row.properties.params = { $ref: '#/definitions/Params' };
  return [
    requests,
    list(
      'thread/settings/updated turn/started turn/completed item/started item/completed item/agentMessage/delta',
    ),
    list('item/commandExecution/requestApproval item/fileChange/requestApproval'),
  ];
}

test('a changed app-server must still have remote targeting, settings receipts and approval methods', () => {
  assert.ok(supportsProtocol(...schema()));
  for (const alter of [
    ([r]) => delete r.definitions.Env.properties.runtimeWorkspaceRoots,
    ([r]) => delete r.definitions.Params.properties.environments,
    ([r]) => delete r.definitions.Params.properties.approvalPolicy,
    ([r]) => delete r.definitions.Params.properties.allowProviderModelFallback,
    ([r]) => r.oneOf.splice(5, 1),
    ([, n]) => n.oneOf.shift(),
    ([, , a]) => a.oneOf.pop(),
  ]) {
    const changed = schema();
    alter(changed);
    assert.equal(supportsProtocol(...changed), false);
  }
});
