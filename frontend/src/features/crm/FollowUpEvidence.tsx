'use client';

import { useState } from 'react';
import Image from 'next/image';
import { ErpButton, ErpField, ErpInlineState, ErpSheet, ErpTextarea } from '@/components/erp';
import { API_ORIGIN, crmAPI, resolveBackendAssetUrl } from '@/lib/api';

export type FollowUpAttachment = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: 'IMAGE' | 'AUDIO' | 'VIDEO';
  withdrawnAt: string | null;
};

const mediaLabel = { IMAGE: 'عکس', AUDIO: 'خلاصه صوتی', VIDEO: 'ویدئو' } as const;

export function FollowUpMediaPlayer({ kind, name, src }: Pick<FollowUpAttachment, 'kind' | 'name'> & { src: string }) {
  const [unavailable, setUnavailable] = useState(false);
  const credentials = src.startsWith('blob:') ? undefined : 'use-credentials';
  if (unavailable) return <ErpInlineState kind="error" title="نمایش این پیوست ممکن نیست." />;
  if (kind === 'AUDIO') {
    return <audio aria-label={name} className="w-full" src={src} crossOrigin={credentials}
      controls preload="metadata" onError={() => setUnavailable(true)} />;
  }
  if (kind === 'VIDEO') {
    return <video aria-label={name} className="max-h-80 w-full" src={src} crossOrigin={credentials}
      controls playsInline preload="metadata" onError={() => setUnavailable(true)} />;
  }
  return <Image alt={name} className="h-auto max-h-80 w-full rounded-lg object-contain" src={src}
    crossOrigin={credentials} width={800} height={600} unoptimized onError={() => setUnavailable(true)} />;
}

export function ReviewFollowUpEvidence({ reportId, attachments, canWithdraw, onWithdrawn }: {
  reportId: string;
  attachments: FollowUpAttachment[];
  canWithdraw?: boolean;
  onWithdrawn?: () => void;
}) {
  const [visible, setVisible] = useState<string[]>([]);
  const [withdrawn, setWithdrawn] = useState<string[]>([]);
  const [target, setTarget] = useState<FollowUpAttachment | null>(null);
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  const handleWithdraw = async () => {
    if (!target || pending || reason.trim().length < 3) return;
    setError('');
    setPending(true);
    try {
      await crmAPI.withdrawFollowUpAttachment(reportId, target.id, reason);
      setWithdrawn(items => [...items, target.id]);
      setVisible(items => items.filter(id => id !== target.id));
      setTarget(null);
      onWithdrawn?.();
    } catch (failure) {
      setError((failure as { response?: { data?: { error?: string } } }).response?.data?.error || 'قطع دسترسی انجام نشد.');
    } finally { setPending(false); }
  };

  if (!attachments.length) return null;
  return <div className="space-y-3">
    <ul className="space-y-3">
      {attachments.map(item => {
        const closed = item.withdrawnAt || withdrawn.includes(item.id);
        const shown = visible.includes(item.id);
        const src = resolveBackendAssetUrl(`${API_ORIGIN}/api/crm/follow-ups/${encodeURIComponent(reportId)}/attachments/${encodeURIComponent(item.id)}`);
        return <li key={item.id} className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 break-all text-sm">{item.kind === 'AUDIO' ? mediaLabel.AUDIO : item.name}</span>
            {closed ? <span className="sds-text-secondary text-sm">دسترسی قطع شده</span> : <>
              <ErpButton label={shown ? 'بستن پیوست' : `باز کردن ${mediaLabel[item.kind]}`} tone="neutral" variant="outline"
                onClick={() => setVisible(items => shown ? items.filter(id => id !== item.id) : [...items, item.id])} />
              {canWithdraw && <ErpButton label="قطع دسترسی" tone="danger" variant="ghost" onClick={() => {
                setReason('');
                setError('');
                setTarget(item);
              }} />}
            </>}
          </div>
          {!closed && shown && <FollowUpMediaPlayer kind={item.kind} name={item.name} src={src} />}
        </li>;
      })}
    </ul>
    <ErpSheet open={Boolean(target)} onClose={() => setTarget(null)} title="قطع دسترسی به پیوست"
      presentation="modal" pending={pending} footer={<ErpButton label="تأیید قطع دسترسی" tone="danger" variant="solid"
        disabled={pending || reason.trim().length < 3} onClick={() => void handleWithdraw()} />}>
      {error && <ErpInlineState kind="error" title={error} />}
      <ErpField label="دلیل قطع دسترسی" required>
        <ErpTextarea value={reason} onChange={event => setReason(event.target.value)} maxLength={1000} disabled={pending} />
      </ErpField>
    </ErpSheet>
  </div>;
}
