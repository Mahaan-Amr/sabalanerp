/** Realtime is a hint. The authorized durable inbox supplies the state after
 * missed events, connection changes and deployment handoffs. Collapse bursts,
 * but perform one trailing read when a hint arrives during an existing read. */
export class NotificationCatchup {
  private stopped = false;
  private dirty = false;
  private running: Promise<void> | null = null;
  constructor(private read: () => Promise<void>) {}

  refresh(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.dirty = true;
    if (!this.running) {
      this.running = Promise.resolve().then(async () => {
        try {
          while (this.dirty && !this.stopped) {
            this.dirty = false;
            try {
              await this.read();
            } catch (error) {
              // A reconnect may have queued a fresh read while the old one failed.
              if (!this.dirty || this.stopped) throw error;
            }
          }
        } finally {
          // Release the slot before settling so a late hint always starts a new read.
          this.running = null;
        }
      });
    }
    return this.running;
  }
  stop() { this.stopped = true; this.dirty = false; }
}
