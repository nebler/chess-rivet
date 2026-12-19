interface Job<Key> {
  key: Key;
  resume?: () => void;
}

/**
 * Yield between positions, never mid-search. Even a game opened manually uses
 * the background engine, leaving the interactive worker free for Analysis.
 * Suspended games keep their PGN cursor, scores and progress on their stack.
 */
export class ReviewQueue<Key = string> {
  private readonly jobs: Job<Key>[] = [];

  promote(key: Key) {
    const index = this.jobs.findIndex(job => job.key === key);
    if (index <= 0) return;
    const job = this.jobs.splice(index, 1)[0]!;
    this.jobs.unshift(job);
    job.resume?.();
  }

  async run<T>(key: Key, priority: boolean, work: (wait: () => Promise<void>) => Promise<T>) {
    const job: Job<Key> = { key };
    this.jobs.push(job);
    if (priority) this.promote(key);
    try {
      return await work(async () => {
        while (this.jobs[0] !== job) {
          await new Promise<void>(resolve => { job.resume = resolve; });
          delete job.resume;
        }
      });
    } finally {
      this.jobs.splice(this.jobs.indexOf(job), 1);
      this.jobs[0]?.resume?.();
    }
  }
}
