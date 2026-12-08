import { normalizeDigits } from '@/lib/numberFormat';

export const dropdownSearchThreshold = 9;

export function normalizeDropdownSearch(value: string) {
  return normalizeDigits(value)
    .toLowerCase()
    .replace(/[يى]/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[\s\u200c\u200d]+/g, '');
}
