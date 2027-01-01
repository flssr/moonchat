/** Serializes async work per conversation key while letting callers still await their own task. */
export class KeyedSerialQueue<K> {
  private readonly tails = new Map<K, Promise<void>>();

  async run(key: K, task: () => Promise<void>): Promise<void> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(task);
    const tail = current.then(
      () => {},
      () => {},
    );
    this.tails.set(key, tail);
    try {
      await current;
    } finally {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}
