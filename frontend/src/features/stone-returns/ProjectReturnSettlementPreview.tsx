import React from 'react';
import { ErpSection, ErpInlineState } from '@/components/erp';
import { ProjectReturnFacts } from './ProjectReturnFacts';
import { displayReturnToman, displayStoneReturnQuantity } from './stoneReturnApi';
import type { ProjectReturnAllocationReview } from './projectReturnAllocationApi';

export function ProjectReturnSettlementPreview({ preview }: { preview: ProjectReturnAllocationReview['settlementPreview'] }) {
  return <>
      {preview?.message && <ErpInlineState kind="stale" title={preview.message} />}
      {preview?.groups.map((group, index) => <ErpSection key={index}
        title={`پیش‌نمایش تسویه · قرارداد ${group.contractNumber}`}>
        <ProjectReturnFacts className="grid-cols-1 md:grid-cols-3" items={[
          ...(group.discountRials && group.discountRials !== '0' ? [
            { label: 'سهم تخفیف تسویه', value: displayReturnToman(group.discountRials) },
          ] : []),
          ...(group.amountRials ? [{ label: 'بستانکاری خالص', value: displayReturnToman(group.amountRials) }] : []),
          ...(group.offsetRials !== '0' ? [{ label: 'تهاتر بدهی', value: displayReturnToman(group.offsetRials) }] : []),
          { label: 'اعتبار آزاد برای تخصیص دستی', value: displayReturnToman(group.freeRials) },
          ...(group.designatedRials !== '0' ? [{ label: 'اختصاص به قرارداد', value: displayReturnToman(group.designatedRials) }] : []),
        ]} />
        {group.rows.map((row, i) => <ProjectReturnFacts key={i} className="grid-cols-2 md:grid-cols-4" items={[
          { label: row.product + ' · برگشت قطعی', value: displayStoneReturnQuantity(row.finalQuantity, row.unit) + ' · ' + displayReturnToman(row.finalRials) },
          { label: 'ارزش ارسال مجدد', value: displayReturnToman(row.redeliveryRials) },
          { label: 'تعهد قابل ارسال', value: displayStoneReturnQuantity(row.reopenedQuantity, row.unit) },
          { label: 'در انتظار تطبیق خروج', value: displayStoneReturnQuantity(row.pendingRedeliveryQuantity, row.unit) },
        ]} />)}
      </ErpSection>)}
  </>;
}
