import { partnerOwner, type PartnerAccess } from './accountingPartnerWorkspace';
import type { Prisma, PrismaClient } from '@prisma/client';
import { AccountingCustomerTreasuryError } from './accountingCustomerTreasury';

type Database = PrismaClient | Prisma.TransactionClient;
const fail = (code: string, message: string, status: number): never => { throw new AccountingCustomerTreasuryError(code, message, status); };
export const customerName = (customer: { companyName: string | null; firstName: string; lastName: string }) => customer.companyName?.trim() || `${customer.firstName} ${customer.lastName}`.trim();

export async function resolveCustomerWorkspace(database: Database, id: string, access?:PartnerAccess) {
  const profile = id.startsWith('customer:') ? null : await database.accountingCustomerProfile.findUnique({ where: { id } });
  if (id.startsWith('partner:') || profile?.partySourceKind==='PARTNER') {
    const customerId=profile?.partySourceId ?? id.slice('partner:'.length);
    const owner=await partnerOwner(database,customerId,access);
    const book=await database.accountingBook.findFirst({where:{isPrimary:true,legalEntityId:profile?.legalEntityId},orderBy:{createdAt:'asc'}});
    const actualProfile=profile ?? (book ? await database.accountingCustomerProfile.findUnique({where:{
      legalEntityId_partySourceKind_partySourceId:{legalEntityId:book.legalEntityId,partySourceKind:'PARTNER',partySourceId:customerId},
    }}) : null);
    const seller=owner.profile.user;
    return { customerId,customer:null,profile:actualProfile,book,sourceKind:'PARTNER' as const,
      displayName:actualProfile?.displayName ?? ('همکار ' + seller.firstName + ' ' + seller.lastName) };
  }
  if (!id.startsWith('customer:') && !profile) return fail('CUSTOMER_PROFILE_NOT_FOUND', 'پرونده مالی مشتری پیدا نشد.', 404);
  if (profile && profile.partySourceKind !== 'CUSTOMER') return fail('DIRECT_CUSTOMER_REQUIRED', 'این پرونده متعلق به مشتری مستقیم سبلان نیست.', 403);
  const customerId = profile?.partySourceId ?? id.slice('customer:'.length);
  const customer = await database.crmCustomer.findUnique({ where: { id: customerId }, select: {
    id: true, firstName: true, lastName: true, companyName: true, trustCategory: true, creditLimitRials: true,
    partnerOwnerProfileId: true, cardDeletedAt: true, isActive: true, workNumber: true, homeNumber: true,
  } });
  if (customer?.partnerOwnerProfileId) return fail('DIRECT_CUSTOMER_REQUIRED', 'پرونده مشتری همکار تابع دسترسی همان پرونده فروش است.', 403);
  if (!customer && !profile) return fail('CUSTOMER_NOT_FOUND', 'مشتری پیدا نشد.', 404);
  const book = await database.accountingBook.findFirst({ where: { isPrimary: true, ...(profile ? { legalEntityId: profile.legalEntityId } : {}) }, orderBy: { createdAt: 'asc' } });
  const actualProfile = profile ?? (book ? await database.accountingCustomerProfile.findUnique({ where: {
    legalEntityId_partySourceKind_partySourceId: { legalEntityId: book.legalEntityId, partySourceKind: 'CUSTOMER', partySourceId: customerId },
  } }) : null);
  return { sourceKind:'CUSTOMER' as const, customerId, customer, profile: actualProfile, book, displayName: customer ? customerName(customer) : profile!.displayName };
}
