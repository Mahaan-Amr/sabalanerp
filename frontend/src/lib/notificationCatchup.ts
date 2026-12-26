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

interface NotificationSocket {
  readonly connected: boolean;
  on(event: 'connect' | 'notification.created', listener: () => void): void;
  off(event: 'connect' | 'notification.created', listener: () => void): void;
}

export function subscribeNotificationHints(
  socket: NotificationSocket | null,
  refresh: () => void,
  browser: EventTarget,
  page: EventTarget & { readonly visibilityState: string },
) {
  const visible = () => { if (page.visibilityState === 'visible') refresh(); };
  const restored = (event: Event) => { if ('persisted' in event && event.persisted) visible(); };
  socket?.on('connect', refresh);
  socket?.on('notification.created', refresh);
  if (socket?.connected) refresh();
  browser.addEventListener('pageshow', restored);
  browser.addEventListener('focus', visible);
  browser.addEventListener('online', visible);
  browser.addEventListener('notifications:read-state-changed', refresh);
  page.addEventListener('visibilitychange', visible);
  const interval = setInterval(visible, 30_000);
  return () => {
    clearInterval(interval);
    socket?.off('connect', refresh);
    socket?.off('notification.created', refresh);
    browser.removeEventListener('pageshow', restored);
    browser.removeEventListener('focus', visible);
    browser.removeEventListener('online', visible);
    browser.removeEventListener('notifications:read-state-changed', refresh);
    page.removeEventListener('visibilitychange', visible);
  };
}
