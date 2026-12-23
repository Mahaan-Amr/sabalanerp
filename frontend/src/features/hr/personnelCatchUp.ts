export type PersonnelHint = 'idle' | 'pending' | 'deferred';

export function personnelHintAction(hint: PersonnelHint, dirty: boolean) {
  if (hint === 'idle') return 'wait';
  if (!dirty) return 'reload';
  return hint === 'pending' ? 'check-access' : 'wait';
}

export function watchPersonnelCatchUp(
  socket: { readonly connected: boolean } | null,
  reload: () => Promise<void>,
  browser: EventTarget = window,
  tab: EventTarget & { readonly hidden: boolean } = document,
) {
  let pending = false;
  const refresh = async () => {
    if (pending || tab.hidden || socket?.connected) return;
    pending = true;
    try {
      await reload();
    } finally {
      pending = false;
    }
  };

  const timer = setInterval(refresh, 30_000);
  browser.addEventListener('focus', refresh);
  tab.addEventListener('visibilitychange', refresh);
  return () => {
    clearInterval(timer);
    browser.removeEventListener('focus', refresh);
    tab.removeEventListener('visibilitychange', refresh);
  };
}
