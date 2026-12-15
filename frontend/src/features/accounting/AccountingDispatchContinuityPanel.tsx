'use client';

import { useEffect, useState } from 'react';
import { CompactSwitch, ErpCard, ErpInlineState } from '@/components/erp';
import { userFacingError } from '@/features/dispatch/userFacingError';
import api from '@/lib/api';

const endpoint = '/accounting/dispatch-continuity';
type State = { enabled: boolean; revision: number };

export default function AccountingDispatchContinuityPanel() {
  const [state, setState] = useState<State>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    api.get<{ data: State }>(endpoint).then(({ data }) => {
      if (active) setState(data.data);
    }).catch(error => {
      if (active && error.response?.status !== 403) setError('وضعیت حالت نبود حسابدار دریافت نشد.');
    });
    return () => { active = false; };
  }, []);

  const change = async (enabled: boolean) => {
    if (!state || working) return;
    setWorking(true);
    setError('');
    try {
      const { data } = await api.put<{ data: State }>(endpoint, { enabled, expectedRevision: state.revision });
      setState(data.data);
    } catch (error) {
      setError(userFacingError(error, 'وضعیت حالت نبود حسابدار تغییر نکرد.'));
      const saved = await api.get<{ data: State }>(endpoint).catch(() => null);
      if (saved) setState(saved.data.data);
    } finally {
      setWorking(false);
    }
  };

  if (!state) return error ? <ErpInlineState kind="error" title={error} /> : null;
  return (
    <ErpCard className="space-y-3 p-4">
      <div className="flex items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="font-semibold sds-text-primary">حالت نبود حسابدار</h2>
          <p className="text-sm sds-text-secondary">
            {state.enabled ? 'روزشمار مهلت ثبت مالی متوقف است.' : 'روزشمار مهلت ثبت مالی فعال است.'}
          </p>
        </div>
        <CompactSwitch label="حالت نبود حسابدار" checked={state.enabled} disabled={working} onChange={change} />
      </div>
      {error && <ErpInlineState kind="error" title={error} />}
    </ErpCard>
  );
}
