export type LoadingIssueRequest = {
  id: string;
  recovery?: { waybillId: string; invoiceId: string; reason: string };
};

const storageKey = 'sabalan.accounting.pendingLoadingIssues.v1';

function readCommands(actorId: string): Record<string, LoadingIssueRequest> {
  const raw = sessionStorage.getItem(storageKey);
  if (!raw) return {};
  const stored = JSON.parse(raw) as { actorId?: string; commands?: Record<string, LoadingIssueRequest> };
  if (stored.actorId !== actorId) {
    sessionStorage.removeItem(storageKey);
    return {};
  }
  return stored.commands ?? {};
}

export function storedLoadingIssue(actorId: string, loadingId: string): LoadingIssueRequest | undefined {
  try {
    const command = readCommands(actorId)[loadingId];
    if (!command || typeof command.id !== 'string' || !/^[a-f0-9-]{36}$/.test(command.id)) return;
    if (command.recovery !== undefined && (!command.recovery ||
        typeof command.recovery.waybillId !== 'string' || typeof command.recovery.invoiceId !== 'string' ||
        typeof command.recovery.reason !== 'string')) return;
    return command;
  } catch {
    return;
  }
}

export function rememberLoadingIssue(actorId: string, loadingId: string, command: LoadingIssueRequest) {
  try {
    const commands = { ...readCommands(actorId), [loadingId]: command };
    sessionStorage.setItem(storageKey, JSON.stringify({ actorId, commands }));
  } catch {
    // The open tab retains the command in memory if storage is unavailable.
  }
}

export function forgetLoadingIssue(actorId: string, loadingId: string, commandId: string) {
  try {
    const commands = readCommands(actorId);
    if (commands[loadingId]?.id !== commandId) return;
    delete commands[loadingId];
    if (Object.keys(commands).length) sessionStorage.setItem(storageKey, JSON.stringify({ actorId, commands }));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // The current request's authoritative receipt still controls its outcome.
  }
}

export function clearOtherActorLoadingIssues(actorId?: string) {
  try {
    if (actorId) readCommands(actorId);
    else sessionStorage.removeItem(storageKey);
  } catch {
    // There is no recoverable command in an inaccessible or malformed record.
  }
}

export const tripIssueKey = (loadingId: string, queueTurnId: string) => JSON.stringify([loadingId, queueTurnId]);

// A pre-upgrade command must keep its original fingerprint. Never append a trip.
export function legacyRetryCommand(
  actorId: string, loadingId: string, command: LoadingIssueRequest, receiptMissing: boolean,
  rows: readonly { loadingId: string; queueTurnId?: string }[],
) {
  const turn = rows[0]?.queueTurnId;
  if (!receiptMissing || !turn || rows.some(row => row.loadingId !== loadingId || row.queueTurnId !== turn)) return;
  const stored = storedLoadingIssue(actorId, loadingId);
  if (!stored || stored.id !== command.id || stored.recovery?.reason !== command.recovery?.reason ||
      stored.recovery?.invoiceId !== command.recovery?.invoiceId || stored.recovery?.waybillId !== command.recovery?.waybillId) return;
  return stored;
}


export function pendingIssuesForTrip(actorId: string, loadingId: string, queueTurnId?: string) {
  return {
    receiptOnly: storedLoadingIssue(actorId, loadingId),
    tripCommand: queueTurnId ? storedLoadingIssue(actorId, tripIssueKey(loadingId, queueTurnId)) : undefined,
  };
}

export function loadingIssueAction(actorId: string, loadingId: string, queueTurnId: string, command: LoadingIssueRequest) {
  const { receiptOnly, tripCommand } = pendingIssuesForTrip(actorId, loadingId, queueTurnId);
  if (receiptOnly) return { kind: 'receipt', storageId: loadingId, command: receiptOnly } as const;
  const storageId = tripIssueKey(loadingId, queueTurnId);
  if (tripCommand && tripCommand.id !== command.id) {
    return { kind: 'receipt', storageId, command: tripCommand } as const;
  }
  return { kind: 'issue', storageId, queueTurnId, command: tripCommand ?? command } as const;
}

export function issuedInvoice(command: LoadingIssueRequest, receipt: unknown) {
  const result = receipt as {
    commandId?: unknown; status?: unknown; invoice?: { id?: unknown; number?: unknown };
  } | undefined;
  if (result?.commandId !== command.id || result.status !== 'ISSUED' ||
      typeof result.invoice?.id !== 'string' || !result.invoice.id ||
      typeof result.invoice.number !== 'string' || !result.invoice.number) {
    throw new Error('Invalid dispatch issue receipt');
  }
  return { id: result.invoice.id, number: result.invoice.number };
}

export async function readLoadingIssueReceipt(
  api: { getLoadingDocumentIssueReceipt(loadingId: string, commandId: string): Promise<{ data: { data?: unknown } }> },
  loadingId: string,
  command: LoadingIssueRequest,
) {
  const response = await api.getLoadingDocumentIssueReceipt(loadingId, command.id);
  return issuedInvoice(command, response.data.data);
}
