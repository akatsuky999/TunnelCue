'use strict';
const { requireThat, projectRoot } = require('./policy');
function policy(mode) {
  requireThat(['ask', 'full'].includes(mode), '未知审批模式。');
  if (mode === 'full')
    return { approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } };
  return {
    approvalPolicy: 'on-request',
    sandboxPolicy: {
      type: 'workspaceWrite',
      writableRoots: [],
      networkAccess: false,
      excludeTmpdirEnvVar: true,
      excludeSlashTmp: true,
    },
  };
}
function settingsMatch(settings, target, mode) {
  const expected = policy(mode),
    env = settings?.environments;
  return !!(
    settings &&
    settings.modelProvider === require('./oauth').PROVIDER &&
    target?.environmentId === 'tunnelcodex' &&
    env?.length === 1 &&
    env[0].environmentId === 'tunnelcodex' &&
    env[0].cwd === target.cwd &&
    env[0].runtimeWorkspaceRoots?.length === 1 &&
    env[0].runtimeWorkspaceRoots[0] === target.cwd &&
    settings.approvalPolicy === expected.approvalPolicy &&
    settings.sandboxPolicy?.type === expected.sandboxPolicy.type &&
    (mode === 'full' || settings.sandboxPolicy.networkAccess === false)
  );
}
function fullTurn(agent) {
  const t = agent.active;
  if (
    !t?.id ||
    t.signal.aborted ||
    agent.closed ||
    agent.channel.closed ||
    agent.changing ||
    !t.full ||
    t.children?.size ||
    t.thread !== agent.thread ||
    agent.permissions?.get(t.thread) !== 'full' ||
    agent.target?.environmentId !== 'tunnelcodex' ||
    agent.target.cwd !== agent.channel.info?.cwd ||
    agent.channel.info.os !== 'linux' ||
    agent.channel.info.dir !== agent.root.path
  )
    return false;
  projectRoot(agent.v, agent.root);
  return true;
}
module.exports = { policy, settingsMatch, fullTurn };
