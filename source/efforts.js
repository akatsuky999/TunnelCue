'use strict';
const { requireThat } = require('./policy');
const regular = ['low', 'medium', 'high', 'xhigh'];
const advanced = ['max', 'persistent'];
function visibility(value) {
  return Object.fromEntries(advanced.map((k) => [k, value?.[k] === true]));
}
function levels(model, prefs) {
  const supported = model?.efforts || [];
  const steps = [...regular, ...['max'].filter((k) => prefs[k])].filter((k) =>
    supported.includes(k),
  );
  return steps.length ? steps : ['none', 'minimal'].filter((k) => supported.includes(k));
}
function menuModels(models, prefs) {
  return models.map((m) => ({
    ...m,
    efforts: levels(m, prefs),
    extras: advanced.filter((k) => m.efforts.includes(k)),
  }));
}
function restore(model, prefs, ...choices) {
  const options = levels(model, prefs);
  return [...choices, model?.effort, 'medium', ...options].find((k) => options.includes(k));
}
function setChoice(s, prefs, model, effort, saved) {
  const entry = s.models.find((x) => x.id === model);
  requireThat(entry, '当前模型不可用。');
  if (effort != null)
    requireThat(
      !s.persistent && levels(entry, prefs).includes(effort),
      '请先退出持续模式，并选择已启用的强度。',
    );
  if (s.model !== model) s.persistent = false;
  s.model = model;
  s.effort = restore(entry, prefs, effort, saved);
}
function setPersistent(s, prefs, enabled) {
  requireThat(typeof enabled === 'boolean', '持续模式选择无效。');
  const entry = s.models.find((x) => x.id === s.model);
  requireThat(
    !enabled || (prefs.persistent && entry?.efforts.includes('persistent')),
    '请在设置 › 推理设置中开启 Persistent，并选择支持它的模型。',
  );
  s.persistent = enabled;
}
function effective(s, prefs) {
  const entry = s.models.find((x) => x.id === s.model);
  if (s.persistent) {
    requireThat(
      prefs.persistent && entry?.efforts.includes('persistent'),
      '当前模型不支持 Persistent。',
    );
    return 'persistent';
  }
  requireThat(
    s.effort === undefined || levels(entry, prefs).includes(s.effort),
    '推理强度不可用。',
  );
  return s.effort;
}
module.exports = {
  advanced,
  visibility,
  levels,
  menuModels,
  restore,
  setChoice,
  setPersistent,
  effective,
};
