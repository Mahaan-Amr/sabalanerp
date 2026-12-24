export type PersonnelHint = 'idle' | 'pending' | 'deferred';

export function personnelHintAction(hint: PersonnelHint, dirty: boolean) {
  if (hint === 'idle') return 'wait';
  if (!dirty) return 'reload';
  return hint === 'pending' ? 'check-access' : 'wait';
}

export function watchPersonnelCatchUp(
  reload: () => Promise<void>,
  browser: EventTarget = window,
  tab: EventTarget & { readonly hidden: boolean } = document,
) {
  let pending = false;
  const refresh = async () => {
    // The server may suppress a hint when its authorization snapshot changes.
    if (pending || tab.hidden) return;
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
