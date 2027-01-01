/** Line drawings on a 24 by 24 grid. They sit beside words, so screen readers skip them. */
const paths = {
  plus: 'M12 5v14M5 12h14',
  approvals: 'M4 12.5 9 17.5 20 6.5',
  permissions: 'M12 3 5 6v5.5c0 4.3 2.9 7.6 7 9.5 4.1-1.9 7-5.2 7-9.5V6Z',
  schedules: 'M12 7v5l3.5 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z',
  skills: 'M12 6.5C10 5 7 4.5 4 5v13c3-.5 6 0 8 1.5 2-1.5 5-2 8-1.5V5c-3-.5-6 0-8 1.5Zm0 0v13',
  libraries: 'M3 7a1 1 0 0 1 1-1h5l2 2.5h9a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z',
  profile: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM4.5 20c.6-3.6 3.6-5.5 7.5-5.5s6.9 1.9 7.5 5.5',
  memory: 'M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1Z',
  tasks:
    'M4 6.5l1.5 1.5L8 5.5M4 12.5 5.5 14 8 11.5M4 18.5 5.5 20 8 17.5M11.5 7H20M11.5 13H20M11.5 19H20',
  workflows: 'M4 4h6v5H4ZM14 15h6v5h-6ZM7 9v5.5a3 3 0 0 0 3 3h4',
  code: 'M9.5 8.5 6 12l3.5 3.5M14.5 8.5 18 12l-3.5 3.5M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z',
  activity: 'M3 12h4l3-7 4 14 3-7h4',
  gateways: 'M4 20V10a8 8 0 0 1 16 0v10M9 20v-9a3 3 0 0 1 6 0v9M2.5 20h19',
  plugins: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0ZM12 17v4',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  pause: 'M8 5v14M16 5v14',
  play: 'M8 5v14l11-7Z',
  signOut: 'M10 4H5v16h5M15 8l4 4-4 4M19 12H9',
  history: 'M4 5v4h4M4.5 9A8.5 8.5 0 1 1 3.5 13M12 8v4.5l3 1.5',
  edit: 'M4 20l1-4L16 5l3 3L8 19ZM13.5 7.5l3 3',
  trash: 'M5 7h14M10 4h4M7 7l1 13h8l1-13M10 11v5M14 11v5',
  attach:
    'M19 11.5 12 18.5a4.5 4.5 0 0 1-6.4-6.4l7.5-7.5a3 3 0 0 1 4.3 4.3l-7.5 7.5a1.5 1.5 0 0 1-2.1-2.1l6.7-6.7',
  send: 'M12 19V5M6 11l6-6 6 6',
  close: 'M6 6l12 12M18 6 6 18',
  sidebar: 'M6 4h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM9.5 4v16',
  compose:
    'M12 5H6a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-6M10 14l.6-2.8L18 3.8l2.2 2.2-7.4 7.4Z',
  copy: 'M9 9h10v11H9ZM15 9V4H5v11h4',
  tick: 'M5 12.5 10 17.5 19 7',
  dots: 'M6 12h.01M12 12h.01M18 12h.01',
  down: 'M6 9.5l6 6 6-6',
  up: 'M6 14.5l6-6 6 6',
  again: 'M20 5v5h-5M19.3 10A8 8 0 1 0 20 13.5',
  download: 'M12 4v11M7 10.5l5 5 5-5M5 20h14',
  document: 'M6 3h8l4 4v14H6ZM14 3v4h4M9 12h6M9 16h6',
  bullets: 'M9 6.5h11M9 12h11M9 17.5h11M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01',
  numbers:
    'M10 6.5h10M10 12h10M10 17.5h10M4 5l1.2-.7V9M3.8 15.2c.9-1.2 2.6-.6 2.3.6-.2.9-1.3 1.6-2.3 2.7h2.6',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  picture: 'M4 5h16v14H4ZM4 16l4.5-4.5 4 4 2.5-2.5 5 5M15.5 9h.01',
  table: 'M4 5h16v14H4ZM4 10h16M4 14.5h16M10 5v14',
  pageBreak: 'M6 9V4h12v5M6 15v5h12v-5M3 12h3M9.5 12h5M18 12h3',
  undo: 'M8 5 4 9l4 4M4 9h10a5 5 0 0 1 0 10h-4',
  redo: 'M16 5l4 4-4 4M20 9H10a5 5 0 0 0 0 10h4',
  comment: 'M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-7l-4.5 4v-4H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z',
  sheet: 'M4 4h16v16H4ZM4 9.3h16M4 14.6h16M9.5 9.3V20M14.8 9.3V20',
  leftSide: 'M4 6h16M4 10h9M4 14h16M4 18h9',
  centerSide: 'M4 6h16M7.5 10h9M4 14h16M7.5 18h9',
  rightSide: 'M4 6h16M11 10h9M4 14h16M11 18h9',
  slides: 'M3 5h18v11H3ZM12 16v4M8.5 20h7M7.5 9h9M7.5 12h5',
  source: 'M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5',
  mail: 'M4 6h16v12H4ZM4 7l8 6 8-6',
  share: 'M12 15V4M8 7.5 12 3.5l4 4M6 11H5v9h14v-9h-1',
  menu: 'M4 7h16M4 12h16M4 17h16',
};

export const Icon = ({ name }: { name: keyof typeof paths }) => (
  <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
    <path d={paths[name]} />
  </svg>
);
