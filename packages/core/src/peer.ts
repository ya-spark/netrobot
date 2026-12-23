import { PluginFailure, type PluginError, toFailure } from '@netrobot/contracts';

/** One end of a connection between two processes. */
export interface Port {
  send(message: unknown): void;
  onMessage(listener: (message: unknown) => void): void;
  onClose(listener: () => void): void;
}

/** A value, or the number of a stream that the other side can read. */
type Wire = { v: unknown } | { s: number };

type Packet =
  | { t: 'call'; id: number; name: string; args: Wire[] }
  | { t: 'ok'; id: number; value: Wire }
  | { t: 'fail'; id: number; error: PluginError }
  /** The reader of a stream asks for one more item, or says it has had enough. */
  | { t: 'next' | 'enough'; id: number; stream: number };

type Handler = (...args: never[]) => unknown;

/**
 * Lets each side call functions on the other, over any connection. Streams go one item at a time,
 * and only when the reader asks, so a slow reader never fills up memory.
 */
export class Peer {
  private readonly waiting = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: unknown) => void }
  >();
  private readonly streams = new Map<number, AsyncIterator<unknown>>();
  private last = 0;
  private closed = false;

  constructor(
    private readonly port: Port,
    private readonly handlers: { [name: string]: Handler },
  ) {
    port.onMessage((packet) => void this.receive(packet as Packet));
    port.onClose(() => this.close());
  }

  call(name: string, ...args: unknown[]): Promise<unknown> {
    return this.request((id) => ({ t: 'call', id, name, args: args.map((a) => this.pack(a)) }));
  }

  /** For a call whose answer is a stream. Nothing is sent until it is read. */
  async *stream(name: string, ...args: unknown[]): AsyncGenerator<unknown> {
    yield* (await this.call(name, ...args)) as AsyncIterable<unknown>;
  }

  /** Every call still open fails, and every stream ends. */
  close() {
    if (this.closed) return;
    this.closed = true;
    for (const { reject } of this.waiting.values()) reject(gone());
    this.waiting.clear();
    for (const stream of this.streams.values()) void stream.return?.().catch(() => undefined);
    this.streams.clear();
  }

  private request(packet: (id: number) => Packet): Promise<unknown> {
    if (this.closed) return Promise.reject(gone());
    const id = ++this.last;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.send(packet(id));
    });
  }

  private send(packet: Packet) {
    if (!this.closed) this.port.send(packet);
  }

  private async receive(packet: Packet) {
    if (packet.t === 'ok') this.settle(packet.id)?.resolve(this.unpack(packet.value));
    else if (packet.t === 'fail') this.settle(packet.id)?.reject(toFailure(packet.error));
    else {
      try {
        this.send({ t: 'ok', id: packet.id, value: this.pack(await this.answer(packet)) });
      } catch (error) {
        const { code, message, retry, approvalId } = toFailure(error);
        const plain = { code, message, retry, ...(approvalId !== undefined && { approvalId }) };
        this.send({ t: 'fail', id: packet.id, error: plain });
      }
    }
  }

  private async answer(packet: Extract<Packet, { t: 'call' | 'next' | 'enough' }>) {
    if (packet.t === 'call') {
      const handler = Object.hasOwn(this.handlers, packet.name) && this.handlers[packet.name];
      if (!handler) throw new PluginFailure('invalid', `There is no call named "${packet.name}".`);
      return handler(...(packet.args.map((arg) => this.unpack(arg)) as never[]));
    }
    const stream = this.streams.get(packet.stream);
    if (packet.t === 'enough' || !stream) {
      this.streams.delete(packet.stream);
      await stream?.return?.();
      return { done: true };
    }
    try {
      const { done, value } = await stream.next();
      if (done) this.streams.delete(packet.stream);
      return done ? { done } : { value };
    } catch (error) {
      this.streams.delete(packet.stream);
      throw error;
    }
  }

  private settle(id: number) {
    const waiting = this.waiting.get(id);
    this.waiting.delete(id);
    return waiting;
  }

  private pack(value: unknown): Wire {
    if (typeof value !== 'object' || value === null || !(Symbol.asyncIterator in value)) {
      return { v: value };
    }
    const id = ++this.last;
    this.streams.set(id, (value as AsyncIterable<unknown>)[Symbol.asyncIterator]());
    return { s: id };
  }

  private unpack(wire: Wire): unknown {
    return 's' in wire ? this.read(wire.s) : wire.v;
  }

  private async *read(stream: number): AsyncGenerator<unknown> {
    let done = false;
    try {
      while (true) {
        const item = (await this.request((id) => ({ t: 'next', id, stream })).catch((error) => {
          done = true;
          throw error;
        })) as { done?: boolean; value?: unknown };
        if (item.done) {
          done = true;
          return;
        }
        yield item.value;
      }
    } finally {
      if (!done && !this.closed) {
        await this.request((id) => ({ t: 'enough', id, stream })).catch(() => undefined);
      }
    }
  }
}

function gone() {
  return new PluginFailure('unavailable', 'This plugin has stopped.');
}
