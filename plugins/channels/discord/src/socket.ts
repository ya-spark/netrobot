export interface Listening<T> {
  /** Ends when the connection does, after everything that came before that. */
  messages: AsyncGenerator<T, void>;
  /** The code it was closed with, once it is. */
  closed(): number | undefined;
  send(message: object): void;
  close(code?: number): void;
}

/** Opens a connection that messages in JSON come in on. */
export async function listen<T>(url: string, stopped: AbortSignal): Promise<Listening<T>> {
  const socket = new WebSocket(url);
  const waiting: T[] = [];
  let code: number | undefined;
  let wake = () => {};
  const over = (why: number) => {
    code ??= why;
    wake();
  };
  const close = (why = 1000) => {
    socket.close(why);
    // The other side may never answer.
    over(why);
  };
  const stop = () => close();
  stopped.addEventListener('abort', stop, { once: true });
  socket.addEventListener('message', ({ data }) => {
    waiting.push(JSON.parse(String(data)) as T);
    wake();
  });
  socket.addEventListener('close', (event) => {
    stopped.removeEventListener('abort', stop);
    over(event.code);
  });
  await new Promise<void>((done, fail) => {
    const late = setTimeout(() => (close(), fail(new Error('It took too long.'))), 20_000);
    const settle = (end: () => void) => () => (clearTimeout(late), end());
    socket.addEventListener('open', settle(done), { once: true });
    socket.addEventListener(
      'close',
      settle(() => fail(new Error('The connection was closed.'))),
    );
    socket.addEventListener(
      'error',
      settle(() => fail(new Error('There is no connection.'))),
    );
  });
  async function* messages() {
    while (true) {
      const next = waiting.shift();
      if (next !== undefined) yield next;
      else if (code !== undefined) return;
      else await new Promise<void>((done) => (wake = done));
    }
  }
  return {
    messages: messages(),
    closed: () => code,
    send: (message) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    },
    close,
  };
}
