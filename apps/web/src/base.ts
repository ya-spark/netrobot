/**
 * The folder NetroBot is served from: "/" on this computer, or such as "/netrobot/" when a proxy
 * puts it under a public address. The page's address always ends in that folder, as routes are in
 * the part after "#".
 */
export const base = () => location.pathname.replace(/[^/]*$/, '');

/** An address of the server, such as "/api/files", as the browser has to ask for it. */
export const served = (path: string) => (path.startsWith('/api/') ? base() + path.slice(1) : path);

/** Every request goes through this, also those of pages that come from other packages. */
export function askUnderBase() {
  const ask = window.fetch.bind(window);
  window.fetch = (input, init) => ask(typeof input === 'string' ? served(input) : input, init);
}
