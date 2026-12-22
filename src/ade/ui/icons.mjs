const paths = {
  team: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 1 0 0 8Zm13 10v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  video: 'M4 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm12 5 6-4v12l-6-4',
  plus: 'M12 5v14M5 12h14', minus: 'M5 12h14', close: 'M6 6l12 12M6 18 18 6', check: 'm4 12 5 5L20 6',
  left: 'm14 6-6 6 6 6', right: 'm10 6 6 6-6 6', down: 'm6 9 6 6 6-6',
  back: 'M19 12H5m6-6-6 6 6 6', enter: 'M20 5v9H4l5 5M4 14l5-5',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  sidebar: 'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM9 4v16',
  split: 'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM15 4v16',
  thread: 'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6 3V6a2 2 0 0 1 2-2Z',
  branch: 'M6 3v12m0 0a3 3 0 1 0 .1 0H6Zm0 0c0-5 12 0 12-6m0-6a3 3 0 1 0 .1 0H18Z',
  fork: 'M6 3v18M6 8c0 6 11 1 11 7v5m-4-4 4 4 4-4',
  git: 'M9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0ZM3 12h6m6 0h6',
  archive: 'M3 4h18v5H3zM5 9v11h14V9m-9 4h4', restore: 'M3 11a9 9 0 1 1 2 7M3 4v7h7m2-4v6l4 2',
  file: 'M5 3h9l5 5v13H5zM14 3v6h5M8 13h8m-8 4h6',
  folder: 'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
  diff: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM12 3v18M5.5 9H10m-2.25-2.25v4.5m6.25 4h4',
  pitch: 'M3 4h18v16H3zM12 4v16m0-11a3 3 0 1 0 .1 0H12ZM3 9h3v6H3m18-6h-3v6h3',
  chart: 'M3 21V4M3 21h18M8 17v-5m5 5V6m5 11V9',
  activity: 'M2 12h5l3-8 4 16 3-8h5', terminal: 'm4 6 6 6-6 6m9 0h7',
  settings: 'M4 6h8m4 0h4M4 12h3m4 0h9M4 18h10m4 0h2M12 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0ZM7 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0ZM14 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0Z',
  pin: 'm8 4 12 0m-2 0v7l3 4H7l3-4V4m4 11v6',
  copy: 'M8 8h12v12H8zM4 16V4h12', edit: 'M4 16 16 4l4 4L8 20H4zm10-10 4 4',
  more: 'M5 12h.1m6.9 0h.1m6.9 0h.1', arrow: 'M12 20V4m-7 7 7-7 7 7',
  link: 'M5 19 19 5M6 5h13v13', refresh: 'M20 10A8 8 0 0 0 5 7L3 10m0-6v6h6m-5 4a8 8 0 0 0 15 3l2-3m0 6v-6h-6',
  clip: 'M20 12 11 21a6 6 0 0 1-8-8l9-9a4 4 0 0 1 6 6l-9 9a2 2 0 0 1-3-3l8-8',
  play: 'M6 3 21 12 6 21Z', stop: 'M6 6h12v12H6z',
  moon: 'M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z', sun: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1M12 7a5 5 0 1 0 .1 0H12Z',
  info: 'M12 3a9 9 0 1 0 .1 0H12Zm0 8v5m0-9v.1',
  shield: 'M12 3 4 6v5q0 6 8 10 8-4 8-10V6zM8 12l3 3 5-6',
  download: 'M12 3v12m0 0-4-4m4 4 4-4M4 19h16',
  clock: 'M12 3a9 9 0 1 0 .1 0H12Zm0 4v6l3 2',
  spark: 'm10 3 2.6 6.5L19 12l-6.4 2.5L10 21l-2.5-6.5L1 12l6.5-2.5zM20 2v5m-2.5-2.5h5',
  layers: 'M3 8 12 3l9 5-9 5zm0 4 9 5 9-5M3 16l9 5 9-5',
  expand: 'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6',
  shrink: 'M10 4v6H4m16 0h-6V4m0 16v-6h6M4 14h6v6',
  note: 'M4 3h16v13l-5 5H4zM15 21v-5h5M8 8h8m-8 4h6',
  code: 'm7 6-5 6 5 6M17 6l5 6-5 6M14 3l-4 18',
  ball: 'M12 2a10 10 0 1 0 .1 0H12Zm0 6 4 3-1.5 5h-5L8 11zM12 8V3m4 8 5-1m-6.5 6 3 4m-8-4-3 4M8 11l-5-1',
  target: 'M12 3a9 9 0 1 0 .1 0H12Zm0 5a4 4 0 1 0 .1 0H12Z',
  up: 'm6 15 6-6 6 6',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  eyeOff: 'M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.1A9.8 9.8 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-4.3 5.2M6.2 6.2A17 17 0 0 0 2 12s3.5 7 10 7c1.6 0 3-.4 4.3-1',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-13M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3',
  draw: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z',
  undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  queue: 'M4 6h16M4 12h10M4 18h10M18 14v6M15 17h6',
  workflow: 'M5 5h5v5H5zM14 5h5v5h-5zM14 14h5v5h-5zM10 7.5h4M16.5 10v4',
  agent: 'M12 2v3M7 7h10a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-6a3 3 0 0 1 3-3Zm2.5 6h.01M14.5 13h.01M9 16h6',
  quote: 'M7 7h4v5H7v2a2 2 0 0 1-2 2M15 7h4v5h-4v2a2 2 0 0 1-2 2',
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3ZM5 11a7 7 0 0 0 14 0M12 18v3m-4 0h8'
};

export function svg(name, attrs = {}, ...children) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  el.append(...children);
  return el;
}

export function icon(name, size = 16) {
  return svg('svg', { 'aria-hidden': 'true', viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
    'stroke-width': name === 'more' ? 3.7 : 1.7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: 'icon' },
  svg('path', { d: paths[name] }));
}
