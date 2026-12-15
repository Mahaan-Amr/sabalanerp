const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

function normalizeSearchDigit(digit: string): string {
  const persian = PERSIAN_DIGITS.indexOf(digit);
  return String(persian >= 0 ? persian : ARABIC_DIGITS.indexOf(digit));
}

export const normalizePersianSearchTokens = (value: unknown, { preserveDigits = false } = {}): string[] =>
  String(value ?? '')
    .normalize('NFKC')
    .replace(/[۰-۹٠-٩]/g, digit => preserveDigits ? digit : normalizeSearchDigit(digit))
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, ' ')
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter(Boolean);

export const expandPersianSearchTokenVariants = (token: string, { includeDigitVariants = false } = {}): string[] => {
  const normalized = normalizePersianSearchTokens(token).join(' ');
  if (!normalized) return [];
  let variants = new Set([normalized]);
  for (let index = 0; index < normalized.length && variants.size < 64; index += 1) {
    const replacement = normalized[index] === 'ی' ? 'ي' : normalized[index] === 'ک' ? 'ك' : null;
    if (!replacement) continue;
    const expanded = new Set(variants);
    for (const value of variants) {
      expanded.add(`${value.slice(0, index)}${replacement}${value.slice(index + 1)}`);
    }
    variants = expanded;
  }
  if (!includeDigitVariants || !/[0-9]/.test(normalized)) return [...variants];

  // Keep the typed digit pattern and the three uniform scripts without enumerating mixed combinations.
  const typed = normalizePersianSearchTokens(token, { preserveDigits: true }).join(' ');
  return [...new Set([...variants].flatMap(value => [
    value,
    value.replace(/[0-9]/g, digit => PERSIAN_DIGITS[Number(digit)]),
    value.replace(/[0-9]/g, digit => ARABIC_DIGITS[Number(digit)]),
    value.replace(/[0-9]/g, (_, index: number) => typed[index]),
  ]))];
};
