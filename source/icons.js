'use strict';
const paths = {
  code: 'm8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16',
  routeTo: 'M3 12h18m-5-5 5 5-5 5',
  external: 'M6 18 18 6M7 6h11v11',
  tree: 'M5 3v14a2 2 0 0 0 2 2h3M5 7h6M12 4h8v6h-8zM12 16h8v6h-8z',
  sliders:
    'M3 7h10m4 0h4M3 17h4m4 0h10M13 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M7 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  compact: 'M4 6h16M4 12h16M4 18h16',
  enter: 'M20 5v7a3 3 0 0 1-3 3H4m5-5-5 5 5 5',
  user: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 20c0-7 16-7 16 0',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
  windowSize: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
  login: 'M13 4h6q2 0 2 2v12q0 2-2 2h-6M3 12h12m-5-5 5 5-5 5',
  checkpoint: 'M3 11a9 9 0 1 1 2 7M3 5v6h6m0 2 2 2 5-6',
  listCheck: 'M3 5l2 2 3-4M11 5h10M3 12l2 2 3-4m3 2h10M3 19l2 2 3-4m3 2h10',
  expand: 'M8 4H4v4M16 4h4v4M4 16v4h4m12-4v4h-4',
  thought: 'M8 17H7a4 4 0 0 1-1-7.9A6.5 6.5 0 0 1 18.5 8a4.5 4.5 0 0 1-1 9H12m-2 2h.2M6 22h.2',
  comment: 'M6 4h12q3 0 3 3v8q0 3-3 3H9l-5 3v-4q-1-1-1-3V7q0-3 3-3zM8 9h8M8 13h5',
  sidebar:
    'M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Zm4 0v16M6 8h1M6 11h1',
  pin: 'm15 3 6 6m-1-1-5 5 1 4-1 1-9-9 1-1 4 1 5-5m-5 10-7 7',
  unpin: 'm3 3 18 18m-9-13 4-4m-1-1 6 6m-1-1-4 4M8 8 6 10l8 8 2-2m-6-2-6 6',
  archive: 'M3 4h18v4H3zM5 8v10q0 2 2 2h10q2 0 2-2V8m-10 4h6',
  restore: 'M4 10v8q0 2 2 2h12q2 0 2-2v-8M12 15V3m-5 5 5-5 5 5',
  trash: 'M3 6h18M9 6V4q0-1 1-1h4q1 0 1 1v2M5 6l1 13q.1 2 2 2h8q1.9 0 2-2l1-13m-9 4v7m4-7v7',

  infinity:
    'M12 12C9 8.4 8.1 7 6 7a5 5 0 0 0 0 10c2.1 0 3-1.4 6-5s3.9-5 6-5a5 5 0 0 1 0 10c-2.1 0-3-1.4-6-5Z',
  right: 'm9 5 7 7-7 7',
  back: 'M20 12H4m7-7-7 7 7 7',
  branch: 'M3 8h17l-4-4M21 16H4l4 4M7 3v2m10 14v2',
  more: 'M5 12h.4m6.4 0h.4m6.4 0h.4',
  down: 'm6 9 6 6 6-6',
  new: 'M12 4H7a4 4 0 0 0-4 4v9a4 4 0 0 0 4 4h9a4 4 0 0 0 4-4v-5M10 14l.8-3.5L18 3.2q1.5-1.4 3 0t0 3L13.5 13z',
  settings:
    'M9.7 3.3Q10 2 11 2h2q1 0 1.3 1.3l.3 1.2 2 .9 1.2-.6q1.2-.5 2 .5l1 1.9q.5 1-.4 1.8l-1 .9v4.2l1 .9q.9.8.4 1.8l-1 1.9q-.8 1-2 .5l-1.2-.6-2 .9-.3 1.2Q14 22 13 22h-2q-1 0-1.3-1.3l-.3-1.2-2-.9-1.2.6q-1.2.5-2-.5l-1-1.9q-.5-1 .4-1.8l1-.9V9.9l-1-.9q-.9-.8-.4-1.8l1-1.9q.8-1 2-.5l1.2.6 2-.9zM15.5 12a3.5 3.5 0 1 0-7 0 3.5 3.5 0 1 0 7 0',
  folder: 'M2 7a2 2 0 0 1 2-2h5l2 2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z M2 10h20',
  laptop: 'M4 17V6q0-2 2-2h12q2 0 2 2v11M2 17h20v1q0 2-2 2H4q-2 0-2-2z',
  plus: 'M4 12h16M12 4v16',
  shield: 'M12 2 4.5 5v6q0 7 7.5 11 7.5-4 7.5-11V5z M12 7v5m0 4h.01',
  send: 'M12 19V5m-7 7 7-7 7 7',
  stop: 'M7 6h10q1 0 1 1v10q0 1-1 1H7q-1 0-1-1V7q0-1 1-1',
  close: 'm6 6 12 12M6 18 18 6',
  check: 'm4 12 5 5L20 6',
  arrowDown: 'M12 4v16m-7-7 7 7 7-7',
  copy: 'M10 9h8q2 0 2 2v8q0 2-2 2h-8q-2 0-2-2v-8q0-2 2-2M4 15q-1 0-1-2V5q0-2 2-2h8q2 0 2 2',
  search: 'M17 10a7 7 0 1 0-14 0 7 7 0 1 0 14 0m-2 5 6 6',
  terminal: 'M5 4h14q3 0 3 3v10q0 3-3 3H5q-3 0-3-3V7q0-3 3-3m1 5 3 3-3 3m6 0h5',
  file: 'M6 2h8l5 5v13q0 2-2 2H6q-2 0-2-2V4q0-2 2-2m7 1v5h5M8 12h7m-7 4h5',
  chart: 'M3 4v16h18M6 10l4 4 5-8 5 3',
  photo: 'M6 3h12q3 0 3 3v12q0 3-3 3H6q-3 0-3-3V6q0-3 3-3m-3 14 6-6 4 4 3-3 5 5M16 8h.3',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5m4 0v4l3 2',
  logout: 'M12 3v9m-6-6a9 9 0 1 0 12 0',
  queue: 'M4 5h16M4 12h12M4 19h8m5-3 3 3-3 3',
};
function icon(key) {
  const svg = document.createElementNS(document.getElementById('used').namespaceURI, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'ic glyph-' + key);
  const path = document.createElementNS(document.getElementById('used').namespaceURI, 'path');
  path.setAttribute('d', paths[key]);
  svg.appendChild(path);
  return svg;
}
for (const el of document.querySelectorAll('[data-icon]')) {
  el.prepend(icon(el.dataset.icon));
  if (el.title) el.setAttribute('aria-label', el.title);
}
