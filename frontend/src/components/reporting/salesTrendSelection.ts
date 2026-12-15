type ContractTrendEvidence = {
  trendKeys?: string[];
  createdAt?: string;
  reportingEventDates?: string[];
};

export function contractsForTrendPoint<T extends ContractTrendEvidence>(contracts: T[], key: string): T[] {
  return contracts.filter(contract => {
    if (contract.trendKeys) return contract.trendKeys.includes(key);
    // Retained full reports supplied Gregorian chart keys and event dates.
    const monthly = /^\d{4}-\d{2}$/.test(key);
    return [contract.createdAt, ...(contract.reportingEventDates || [])].some(value => {
      if (!value) return false;
      const date = new Date(value);
      if (!Number.isFinite(date.getTime())) return false;
      return key === (monthly
        ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
        : date.toISOString().slice(0, 10));
    });
  });
}
