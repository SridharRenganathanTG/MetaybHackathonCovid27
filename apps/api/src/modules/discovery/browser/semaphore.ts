/**
 * Counting semaphore with a bounded wait queue and per-waiter timeout.
 * Used to cap concurrent browser sessions and shed load instead of queueing
 * without limit.
 */

export class CapacityError extends Error {
  constructor(public readonly reason: "queue_full" | "queue_timeout") {
    super(`Capacity unavailable: ${reason}`);
    this.name = "CapacityError";
  }
}

interface Waiter {
  grant: (release: () => void) => void;
  timer: NodeJS.Timeout;
}

export class Semaphore {
  private active = 0;
  private readonly queue: Waiter[] = [];

  constructor(
    private readonly maxConcurrent: number,
    private readonly maxQueued: number
  ) {
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) throw new Error("maxConcurrent must be >= 1");
    if (!Number.isInteger(maxQueued) || maxQueued < 0) throw new Error("maxQueued must be >= 0");
  }

  get activeCount(): number {
    return this.active;
  }

  get queuedCount(): number {
    return this.queue.length;
  }

  acquire(timeoutMs: number): Promise<() => void> {
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return Promise.resolve(this.createRelease());
    }
    if (this.queue.length >= this.maxQueued) return Promise.reject(new CapacityError("queue_full"));

    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        grant: resolve,
        timer: setTimeout(() => {
          const index = this.queue.indexOf(waiter);
          if (index !== -1) this.queue.splice(index, 1);
          reject(new CapacityError("queue_timeout"));
        }, timeoutMs)
      };
      this.queue.push(waiter);
    });
  }

  private createRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.queue.shift();
      if (next) {
        clearTimeout(next.timer);
        // The slot passes directly to the next waiter; active count is unchanged.
        next.grant(this.createRelease());
      } else {
        this.active -= 1;
      }
    };
  }
}
