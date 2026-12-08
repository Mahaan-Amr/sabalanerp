export function salesCustomerHref(path: string) {
  return `${path}?workspace=sales`;
}

export const salesCustomerDirectory = salesCustomerHref('/dashboard/crm/customers');
