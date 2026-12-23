/** Lets only so many jobs run at once. Those a person asked for go before scheduled ones. */
export class Slots {
  private used = 0;
  private readonly line: { first: boolean; go: () => void }[] = [];

  /** Waits for a place, and gives back what frees it. */
  async take(limit: number, first: boolean, stop: AbortSignal): Promise<() => void> {
    stop.throwIfAborted();
    if (this.used < limit) this.used++;
    else {
      await new Promise<void>((resolve, reject) => {
        const entry = {
          first,
          go: () => {
            stop.removeEventListener('abort', leave);
            resolve();
          },
        };
        const leave = () => {
          this.line.splice(this.line.indexOf(entry), 1);
          reject(stop.reason as Error);
        };
        stop.addEventListener('abort', leave, { once: true });
        this.line.push(entry);
      });
    }
    return () => {
      const next = this.line.findIndex((entry) => entry.first);
      const [entry] = this.line.splice(next === -1 ? 0 : next, 1);
      // The place passes straight on.
      if (entry) entry.go();
      else this.used--;
    };
  }
}
