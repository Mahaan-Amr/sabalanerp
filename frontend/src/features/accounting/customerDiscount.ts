import { normalizeAccountAmount } from './customerAccountModel';

export function discountRials(value: string) {
  const text = value.trim();
  if (!/^(?:[0-9۰-۹٠-٩]+|[0-9۰-۹٠-٩]{1,3}(?:[,٬][0-9۰-۹٠-٩]{3})+)$/.test(text)) return null;
  const rials = normalizeAccountAmount(text).replace(/^0+/, '');
  return rials && rials.length <= 20 ? rials : null;
}
