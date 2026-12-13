import type { Prisma } from '@prisma/client';

export const contractCustomerProfileSelect = {
  isProspectiveContact: true, firstName: true, lastName: true, activityCategory: true,
} satisfies Prisma.CrmCustomerSelect;

export const isContractCustomerProfileReady = (customer: {
  isProspectiveContact: boolean;
  firstName: string;
  lastName: string;
  activityCategory: string | null;
}) => !customer.isProspectiveContact || Boolean(customer.firstName.trim() && customer.lastName.trim() && customer.activityCategory);

export const contractCustomerProfileReadyWhere = {
  OR: [
    { isProspectiveContact: false },
    { activityCategory: { not: null }, firstName: { not: '' }, lastName: { not: '' } },
  ],
} satisfies Prisma.CrmCustomerWhereInput;
