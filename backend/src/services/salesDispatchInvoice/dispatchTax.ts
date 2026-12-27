import type { AccountingTaxRule } from '@prisma/client';

type Rule = Pick<AccountingTaxRule, 'invoicePattern' | 'code' | 'version' | 'components' | 'allocationRule' |
  'roundingRule' | 'citation' | 'exempt' | 'exemptionReason'>;

export function assessDispatchTax(values: bigint[], rules: Rule[]) {
  const direct = rules.filter(row=>row.invoicePattern==='DISPATCH');
  const [rule,...others] = direct.length ? direct : rules;
  const rateBasisPoints = (rule?.components as {rateBasisPoints?:unknown})?.rateBasisPoints;
  if (!rule || others.length || typeof rateBasisPoints!=='number' || !Number.isInteger(rateBasisPoints) ||
      rateBasisPoints<0 || rateBasisPoints>10000 || !rule.citation.trim() || rule.roundingRule!=='HALF_UP_IRR' ||
      (rule.exempt && (!rule.exemptionReason?.trim() || rateBasisPoints!==0)) ||
      (rule.allocationRule!=='INCLUSIVE' && rateBasisPoints!==0)) return null;
  const rate=BigInt(rateBasisPoints);
  const taxRule={id:rule.code,version:rule.version,citation:rule.citation,exempt:rule.exempt,rateBasisPoints};
  const lines=values.map(value=>{
    const netRials=(value*10000n+(10000n+rate)/2n)/(10000n+rate);
    return {netRials,taxRials:(netRials*rate+5000n)/10000n,taxRule};
  });
  return lines.every((line,index)=>line.netRials+line.taxRials===values[index]) ? lines : null;
}
