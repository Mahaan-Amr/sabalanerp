import { releaseContractAdvanceWithin } from './customerAdvanceRelease';
import { confirmationResendCooldownError } from './contractConfirmationPolicy';
import { enqueueContractCancellationNotice } from './contractCancellationNotice';
import { prisma } from '../lib/prisma';
import { isOrdinaryCommercialFlow, assertCommercialActionAvailable, markCustomerAcceptance, lockOrdinaryContract } from './ordinaryContractLifecycle';
import { isQualifyingCrmSale } from './crmFirstSale';
import { PrismaClient, Prisma } from '@prisma/client';
import crypto from 'crypto';
import smsService from './smsService';
import { recordContractCancellation } from './salesAttributionService';
import type { PartnerConfirmationHooks } from './partnerSales/customerOutput/existingFlow';
import { createPrismaPartnerConfirmationHooks } from './partnerSales/customerOutput/prismaHooks';
import { provisionApprovedSalesContractCustomer } from './accountingCustomerTreasuryPrisma';


const LINK_TTL_DAYS = parseInt(process.env.CONTRACT_CONFIRM_LINK_TTL_DAYS || '60', 10);
const OTP_TTL_MINUTES = parseInt(process.env.CONTRACT_CONFIRM_OTP_TTL_MINUTES || '10', 10);
const MAX_ATTEMPTS = parseInt(process.env.CONTRACT_CONFIRM_MAX_ATTEMPTS || '5', 10);

export interface RequestEvidenceMeta {
  ipAddress?: string;
  userAgent?: string;
  acceptLanguage?: string;
  deviceFingerprint?: string;
  referrer?: string;
}

export interface SendConfirmationResult {
  success: boolean;
  error?: string;
  data?: {
    contractId: string;
    status: string;
    phoneNumber: string;
    publicLink?: string;
    /** Local sandbox acceptance only; never present in production. */
    debugOtp?: string;
    expiresAt: string;
    otpExpiresAt: string;
    messageId?: string;
  };
}

const hashValue = (value: string) =>
  crypto.createHash('sha256').update(value).digest('hex');

const generateOtp = () => String(Math.floor(100000 + Math.random() * 900000));

const generatePublicToken = () => crypto.randomBytes(32).toString('hex');

const nowPlusDays = (days: number) => new Date(Date.now() + days * 24 * 60 * 60 * 1000);
const nowPlusMinutes = (minutes: number) => new Date(Date.now() + minutes * 60 * 1000);

function normalizePhoneNumber(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (digits.startsWith('0098')) return `0${digits.slice(4)}`;
  if (digits.startsWith('98') && digits.length === 12) return `0${digits.slice(2)}`;
  if (digits.startsWith('9') && digits.length === 10) return `0${digits}`;
  return digits;
}

function normalizeIranMobileNumber(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const normalized = normalizePhoneNumber(value.trim());
  return /^09\d{9}$/.test(normalized) ? normalized : null;
}

export function customerConfirmationRecipients(customer: any): string[] {
  const allRecords = Array.isArray(customer?.phoneNumbers) ? customer.phoneNumbers : [];
  const phoneNumbers = allRecords.filter((p: any) => p?.isActive !== false);
  const activeNumbers = new Set(phoneNumbers.map((p: any) => normalizeIranMobileNumber(p?.number)));
  const inactiveNumbers = new Set(allRecords.filter((p: any) => p?.isActive === false)
    .map((p: any) => normalizeIranMobileNumber(p?.number)));
  const primaryMobile = phoneNumbers.find((p: any) => p?.isPrimary && p?.type === 'mobile')?.number;
  const mobileNumbers = phoneNumbers.filter((p: any) => p?.type === 'mobile').map((p: any) => p?.number);
  const primaryPhone = phoneNumbers.find((p: any) => p?.isPrimary)?.number;
  const activePhones = phoneNumbers.filter((p: any) => p?.isActive !== false).map((p: any) => p?.number);
  const allPhones = phoneNumbers.map((p: any) => p?.number);

  const contact = customer?.primaryContact?.isActive === false ? null : customer?.primaryContact;
  return [...new Set([
    primaryMobile,
    ...mobileNumbers,
    primaryPhone,
    contact?.mobile,
    contact?.phone,
    customer?.projectManagerNumber,
    ...activePhones,
    ...allPhones,
    customer?.homeNumber,
    customer?.workNumber
  ].map(normalizeIranMobileNumber).filter((phone): phone is string => phone !== null
    && (!inactiveNumbers.has(phone) || activeNumbers.has(phone))))];
}

function extractCustomerPhone(customer: any): string | null {
  return customerConfirmationRecipients(customer)[0] || null;
}

function extractCustomerName(customer: any): string {
  const fullName = [customer?.firstName, customer?.lastName].filter(Boolean).join(' ').trim();
  if (fullName) {
    return fullName;
  }
  return customer?.companyName || 'مشتری';
}

function serializePublicContract(session: any) {
  const contract = session.contract;

  return {
    sessionId: session.id,
    status: session.status,
    contractStatus: contract.status,
    commercialFlowVersion: contract.commercialFlowVersion,
    verifiedAt: session.verifiedAt,
    otpExpiresAt: session.otpExpiresAt,
    linkExpiresAt: session.linkExpiresAt,
    contract: {
      id: contract.id,
      contractNumber: contract.contractNumber,
      title: contract.title,
      titlePersian: contract.titlePersian,
      contractData: contract.contractData,
      totalAmount: contract.totalAmount,
      currency: contract.currency,
      createdAt: contract.createdAt,
      customer: {
        firstName: contract.customer.firstName,
        lastName: contract.customer.lastName,
        companyName: contract.customer.companyName,
        phoneNumber: session.phoneNumber
      },
      items: contract.items,
      deliveries: contract.deliveries,
      payments: contract.payments
    }
  };
}

async function createAuditLog(params: {
  contractId: string;
  sessionId?: string | null;
  eventType: string;
  eventPayloadJson?: any;
  provider?: string;
  providerMessageId?: string;
  providerRawResponse?: any;
  meta?: RequestEvidenceMeta;
}, client: PrismaClient | Prisma.TransactionClient = prisma) {
  const payloadHash = hashValue(
    JSON.stringify({
      contractId: params.contractId,
      sessionId: params.sessionId || null,
      eventType: params.eventType,
      eventPayloadJson: params.eventPayloadJson || null,
      provider: params.provider || null,
      providerMessageId: params.providerMessageId || null,
      at: new Date().toISOString()
    })
  );

  await client.contractConfirmationAuditLog.create({
    data: {
      contractId: params.contractId,
      sessionId: params.sessionId || null,
      eventType: params.eventType,
      eventPayloadJson: params.eventPayloadJson || null,
      provider: params.provider || null,
      providerMessageId: params.providerMessageId || null,
      providerRawResponse: params.providerRawResponse || null,
      ipAddress: params.meta?.ipAddress || null,
      userAgent: params.meta?.userAgent || null,
      acceptLanguage: params.meta?.acceptLanguage || null,
      deviceFingerprint: params.meta?.deviceFingerprint || null,
      referrer: params.meta?.referrer || null,
      eventHash: payloadHash
    }
  });
}

export class ContractConfirmationService {
  constructor(private readonly partnerOutput?: PartnerConfirmationHooks) {}
  private async findSessionByContractAndPhone(
    contractNumber: string,
    phoneNumber: string,
    allowedStatuses = ['PENDING']
  ) {
    const normalizedInputPhone = normalizePhoneNumber(phoneNumber);
    if (!contractNumber.trim() || !normalizedInputPhone) {
      return { success: false, error: 'شماره قرارداد و شماره تماس الزامی است' };
    }

    const contract = await prisma.salesContract.findUnique({
      where: { contractNumber: contractNumber.trim() },
      include: {
        publicConfirmations: {
          where: {
            status: { in: allowedStatuses }
          },
          orderBy: { createdAt: 'desc' },
          take: 10
        },
        customer: {
          include: {
            phoneNumbers: { orderBy: { createdAt: 'asc' } },
            primaryContact: true
          }
        },
        items: { where: { retiredAt: null },
          include: {
            product: true
          }
        },
        deliveries: {
          include: { products: true }
        },
        payments: {
          include: {
            installments: true
          }
        },
        department: true
      }
    });

    if (!contract) {
      return { success: false, error: 'قرارداد قابل تایید یافت نشد' };
    }

    const session = contract.publicConfirmations.find(
      (item) => normalizePhoneNumber(item.phoneNumber) === normalizedInputPhone
    );

    if (!session) {
      return { success: false, error: 'نشست تایید فعالی برای این شماره پیدا نشد' };
    }

    if (session.linkExpiresAt < new Date()) {
      await prisma.contractPublicConfirmation.update({
        where: { id: session.id },
        data: { status: 'EXPIRED' }
      });
      return { success: false, error: 'مهلت تایید قرارداد به پایان رسیده است' };
    }

    return {
      success: true,
      session: {
        ...session,
        contract
      }
    };
  }

  async sendForConfirmation(params: {
    contractId: string;
    requestedBy: string;
    resend?: boolean;
    explicitToken?: string;
    recipientPhoneNumber?: string;
    publicResend?: boolean;
    meta?: RequestEvidenceMeta;
  }): Promise<SendConfirmationResult> {
    const partner = await this.partnerOutput?.sendForConfirmation(params);
    if (partner !== undefined) return partner;
    // Serialize send, edit and acceptance on the same contract. Do not rotate
    // usable credentials until the provider has accepted their replacement.
    return prisma.$transaction(async tx => {
      const locked = await lockOrdinaryContract(tx, params.contractId);
      const contract = await tx.salesContract.findUnique({
        where: { id: params.contractId },
        include: {
          customer: {
            include: {
              phoneNumbers: { orderBy: { createdAt: 'asc' } },
              primaryContact: true
            }
          }
        }
      });

      if (!contract) {
        return { success: false, error: 'قرارداد یافت نشد' };
      }

      if (contract.isInactive || contract.status === 'CANCELLED') {
        return { success: false, error: 'قرارداد لغو شده است' };
      }
      if (isOrdinaryCommercialFlow(contract)) {
        try { assertCommercialActionAvailable(locked); } catch { return { success: false, error: 'قرارداد منقضی یا غیرفعال است؛ مدیر فروش باید وضعیت آن را بررسی کند.' }; }
        if (contract.customerAcceptanceRevision === contract.commercialRevision) return { success: false, error: 'پذیرش این نسخه قرارداد قبلاً ثبت شده است.' };
      }

      const recipients = customerConfirmationRecipients(contract.customer);
      const phoneNumber = params.recipientPhoneNumber === undefined ? recipients[0]
        : normalizeIranMobileNumber(params.recipientPhoneNumber);
      if (params.recipientPhoneNumber !== undefined && (!phoneNumber || !recipients.includes(phoneNumber))) {
        return { success: false, error: 'شماره انتخاب‌شده دیگر در اطلاعات فعال مشتری نیست؛ شماره‌های مشتری را تازه‌سازی کنید.' };
      }
      if (!phoneNumber) {
        return { success: false, error: 'شماره موبایل معتبر برای مشتری در CRM ثبت نشده است' };
      }

      const existingActiveSession = await tx.contractPublicConfirmation.findFirst({
        where: {
          contractId: params.contractId,
          ...(isOrdinaryCommercialFlow(contract) ? { commercialRevision: contract.commercialRevision } : {}),
          status: 'PENDING',
          linkExpiresAt: { gt: new Date() }
        },
        orderBy: { createdAt: 'desc' }
      });

      if (params.publicResend && (!existingActiveSession || normalizePhoneNumber(existingActiveSession.phoneNumber) !== phoneNumber
        || (params.explicitToken && existingActiveSession.tokenHash !== hashValue(params.explicitToken)))) {
        return { success: false, error: 'شماره یا درخواست تأیید تغییر کرده است؛ ارسال تازه را از فروشنده بخواهید.' };
      }
      if (existingActiveSession) {
        const cooldownError = confirmationResendCooldownError(existingActiveSession.lastSentAt, new Date());
        if (cooldownError) return { success: false, error: cooldownError };
      }

      const otpCode = generateOtp();
      const otpCodeHash = hashValue(otpCode);
      const otpExpiresAt = nowPlusMinutes(OTP_TTL_MINUTES);

      const smsResult = await smsService.sendContractConfirmationMessage({
        phoneNumber, code: otpCode, customerName: extractCustomerName(contract.customer), contractNumber: contract.contractNumber
      });
      if (!smsResult.success) {
        await createAuditLog({ contractId: contract.id, sessionId: existingActiveSession?.id,
          eventType: 'SMS_FAILED', eventPayloadJson: { resend: !!params.resend, phoneNumber, requestedBy: params.requestedBy },
          provider: 'sms.ir', providerRawResponse: smsResult.rawResponse, meta: params.meta }, tx);
        return { success: false, error: smsResult.error || 'ارسال پیامک تایید انجام نشد' };
      }

      let rawToken: string | null = null;
      let session = existingActiveSession;

      if (session && params.resend && normalizePhoneNumber(session.phoneNumber) === phoneNumber) {
        session = await tx.contractPublicConfirmation.update({
          where: { id: session.id },
          data: {
            otpCodeHash,
            otpExpiresAt,
            attemptsUsed: 0,
            resendCount: session.resendCount + 1,
            lastSentAt: new Date()
          }
        });
        rawToken = params.explicitToken || null;
      } else {
        await tx.contractPublicConfirmation.updateMany({
          where: {
            contractId: params.contractId,
            status: 'PENDING'
          },
          data: {
            status: 'CANCELLED',
            cancelledAt: new Date()
          }
        });

        rawToken = generatePublicToken();
        session = await tx.contractPublicConfirmation.create({
          data: {
            contractId: params.contractId,
            commercialRevision: isOrdinaryCommercialFlow(contract) ? contract.commercialRevision : null,
            tokenHash: hashValue(rawToken),
            phoneNumber,
            otpCodeHash,
            otpExpiresAt,
            linkExpiresAt: nowPlusDays(LINK_TTL_DAYS),
            status: 'PENDING',
            maxAttempts: MAX_ATTEMPTS,
            attemptsUsed: 0,
            lastSentAt: new Date(),
            resendCount: params.resend ? 1 : 0,
            createdBy: params.requestedBy
          }
        });
      }

      if (!session) {
        return { success: false, error: 'ایجاد نشست تایید قرارداد ممکن نبود' };
      }

      if (!rawToken) {
        rawToken = generatePublicToken();
        await tx.contractPublicConfirmation.update({
          where: { id: session.id },
          data: { tokenHash: hashValue(rawToken) }
        });
      }

      const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
      const publicLink = `${frontendUrl}/contracts/confirm/${rawToken}`;

      await createAuditLog({
        contractId: contract.id,
        sessionId: session.id,
        eventType: 'LINK_CREATED',
        eventPayloadJson: {
          linkExpiresAt: session.linkExpiresAt.toISOString(),
          otpExpiresAt: session.otpExpiresAt.toISOString(),
          resend: !!params.resend,
          phoneNumber,
          previousPhoneNumber: existingActiveSession?.phoneNumber || null,
          requestedBy: params.requestedBy
        },
        meta: params.meta
      }, tx);

      await createAuditLog({
        contractId: contract.id,
        sessionId: session.id,
        eventType: 'SMS_SENT',
        eventPayloadJson: {
          resend: !!params.resend,
          smsSuccess: smsResult.success,
          phoneNumber,
          requestedBy: params.requestedBy
        },
        provider: 'sms.ir',
        providerMessageId: smsResult.messageId ? String(smsResult.messageId) : undefined,
        providerRawResponse: smsResult.rawResponse,
        meta: params.meta
      }, tx);

      const sentStatus = await (async () => {
        const current = await lockOrdinaryContract(tx, contract.id);
        const active = await tx.contractPublicConfirmation.findUnique({ where: { id: session!.id } });
        const changed = current.commercialFlowVersion !== contract.commercialFlowVersion
          || (isOrdinaryCommercialFlow(current) && current.commercialRevision !== session!.commercialRevision);
        let unavailable = changed || active?.status !== 'PENDING';
        try { assertCommercialActionAvailable(current); } catch { unavailable = true; }
        if (unavailable) {
          await tx.contractPublicConfirmation.updateMany({ where: { id: session!.id, status: 'PENDING' }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
          return null;
        }
        if (current.status === 'DRAFT' && !isOrdinaryCommercialFlow(current)) {
          await tx.salesContract.update({ where: { id: current.id }, data: { status: 'PENDING_APPROVAL',
            signatures: { ...((current.signatures as any) || {}), digitalConfirmation: { status: 'PENDING',
              sentAt: new Date().toISOString(), phoneNumber, sessionId: session!.id } },
          } });
          return 'PENDING_APPROVAL';
        }
        return current.status;
      })();
      if (!sentStatus) return { success: false, error: 'نسخه یا وضعیت قرارداد هنگام ارسال تغییر کرد؛ صفحه را تازه کنید و برای نسخه فعلی دوباره پیام تأیید بفرستید.' };

      return {
        success: true,
        data: {
          contractId: contract.id,
          status: sentStatus,
          phoneNumber,
          publicLink,
          expiresAt: session.linkExpiresAt.toISOString(),
          otpExpiresAt: session.otpExpiresAt.toISOString(),
          messageId: smsResult.messageId ? String(smsResult.messageId) : undefined
        }
      };
    }, { maxWait: 10_000, timeout: Math.max(45_000, Number.parseInt(process.env.SMS_IR_TIMEOUT_MS || '30000', 10) + 15_000) });
  }

  async getConfirmationStatus(contractId: string) {
    const contract = await prisma.salesContract.findUnique({
      where: { id: contractId },
      include: {
        customer: { include: { phoneNumbers: { orderBy: { createdAt: 'asc' } }, primaryContact: true } },
        publicConfirmations: {
          orderBy: { createdAt: 'desc' },
          take: 1
        }
      }
    });

    if (!contract) {
      return { success: false, error: 'قرارداد یافت نشد' };
    }

    const session = contract.publicConfirmations[0] || null;

    const lastOpen = await prisma.contractConfirmationAuditLog.findFirst({
      where: {
        contractId,
        sessionId: session?.id || undefined,
        eventType: 'LINK_OPENED'
      },
      orderBy: { eventAt: 'desc' }
    });

    return {
      success: true,
      data: {
        contractId,
        contractStatus: contract.status,
        commercialFlowVersion: contract.commercialFlowVersion,
        sessionStatus: session?.status || null,
        phoneNumber: session?.phoneNumber || null,
        availablePhoneNumbers: customerConfirmationRecipients(contract.customer),
        defaultPhoneNumber: extractCustomerPhone(contract.customer),
        linkExpiresAt: session?.linkExpiresAt || null,
        otpExpiresAt: session?.otpExpiresAt || null,
        attemptsUsed: session?.attemptsUsed || 0,
        maxAttempts: session?.maxAttempts || MAX_ATTEMPTS,
        resendCount: session?.resendCount || 0,
        lastSentAt: session?.lastSentAt || null,
        lastOpenedAt: lastOpen?.eventAt || null,
        verifiedAt: session?.verifiedAt || null,
        isApproved: isOrdinaryCommercialFlow(contract) ? contract.customerAcceptanceRevision === contract.commercialRevision : contract.status === 'APPROVED'
      }
    };
  }

  async getPublicContractByToken(token: string, meta?: RequestEvidenceMeta) {
    const partner = await this.partnerOutput?.getPublicContractByToken(token, meta);
    if (partner !== undefined) return partner;
    const tokenHash = hashValue(token);
    const session = await prisma.contractPublicConfirmation.findUnique({
      where: { tokenHash },
      include: {
        contract: {
          include: {
            customer: {
              include: {
                phoneNumbers: true,
                primaryContact: true
              }
            },
            items: { where: { retiredAt: null },
              include: {
                product: true
              }
            },
            deliveries: true,
            payments: {
              include: {
                installments: true
              }
            },
            department: true
          }
        }
      }
    });

    if (!session) {
      return { success: false, error: 'لینک تایید معتبر نیست' };
    }

    if (session.status === 'CANCELLED') {
      return { success: false, error: 'این لینک دیگر قابل استفاده نیست' };
    }
    if (isOrdinaryCommercialFlow(session.contract) && session.commercialRevision !== session.contract.commercialRevision) {
      return { success: false, error: 'این نسخه قرارداد تغییر کرده است؛ لینک نسخه تازه را از فروش دریافت کنید.' };
    }

    if (session.linkExpiresAt < new Date()) {
      await prisma.contractPublicConfirmation.update({
        where: { id: session.id },
        data: { status: 'EXPIRED' }
      });
      return { success: false, error: 'مهلت لینک تایید به پایان رسیده است' };
    }

    await createAuditLog({
      contractId: session.contractId,
      sessionId: session.id,
      eventType: 'LINK_OPENED',
      eventPayloadJson: {
        linkExpiresAt: session.linkExpiresAt.toISOString()
      },
      meta
    });

    return {
      success: true,
      data: serializePublicContract(session)
    };
  }

  async getPublicContractByManualLookup(params: {
    contractNumber: string;
    phoneNumber: string;
    meta?: RequestEvidenceMeta;
  }) {
    const partner = await this.partnerOutput?.getPublicContractByManualLookup(params);
    if (partner !== undefined) return partner;
    const lookup = await this.findSessionByContractAndPhone(params.contractNumber, params.phoneNumber, [
      'PENDING',
      'VERIFIED'
    ]);

    if (!lookup.success || !lookup.session) {
      return { success: false, error: lookup.error || 'قرارداد قابل تایید یافت نشد' };
    }

    const session = lookup.session;

    if (isOrdinaryCommercialFlow(session.contract) && session.commercialRevision !== session.contract.commercialRevision) {
      return { success: false, error: 'این نسخه قرارداد تغییر کرده است؛ لینک نسخه تازه را از فروش دریافت کنید.' };
    }

    await createAuditLog({
      contractId: session.contractId,
      sessionId: session.id,
      eventType: 'MANUAL_LOOKUP_OPENED',
      eventPayloadJson: {
        contractNumber: session.contract.contractNumber,
        linkExpiresAt: session.linkExpiresAt.toISOString()
      },
      meta: params.meta
    });

    return {
      success: true,
      data: serializePublicContract(session)
    };
  }

  async verifyPublicOtp(params: {
    token: string;
    code: string;
    meta?: RequestEvidenceMeta;
  }) {
    const partner = await this.partnerOutput?.verifyPublicOtp(params);
    if (partner !== undefined) return partner;
    const tokenHash = hashValue(params.token);
    const session = await prisma.contractPublicConfirmation.findUnique({
      where: { tokenHash },
      include: { contract: true }
    });

    if (!session) {
      return { success: false, error: 'لینک تایید معتبر نیست' };
    }

    if (session.status !== 'PENDING') {
      return { success: false, error: 'این نشست تایید دیگر قابل استفاده نیست' };
    }

    if (session.linkExpiresAt < new Date()) {
      await prisma.contractPublicConfirmation.update({
        where: { id: session.id },
        data: { status: 'EXPIRED' }
      });
      return { success: false, error: 'مهلت لینک تایید به پایان رسیده است' };
    }

    await createAuditLog({
      contractId: session.contractId,
      sessionId: session.id,
      eventType: 'OTP_SUBMITTED',
      eventPayloadJson: {
        codeLength: params.code.length
      },
      meta: params.meta
    });

    if (session.otpExpiresAt < new Date()) {
      return { success: false, error: 'مهلت کد تایید به پایان رسیده است' };
    }

    if (session.attemptsUsed >= session.maxAttempts) {
      return { success: false, error: 'تعداد تلاش‌های مجاز به پایان رسیده است' };
    }

    const nextAttempts = session.attemptsUsed + 1;
    const codeHash = hashValue(params.code.trim());

    if (codeHash !== session.otpCodeHash) {
      await prisma.contractPublicConfirmation.updateMany({
        where: { id: session.id, status: 'PENDING', attemptsUsed: session.attemptsUsed },
        data: {
          attemptsUsed: nextAttempts,
          status: nextAttempts >= session.maxAttempts ? 'EXPIRED' : 'PENDING'
        }
      });

      await createAuditLog({
        contractId: session.contractId,
        sessionId: session.id,
        eventType: 'OTP_FAILED',
        eventPayloadJson: {
          attemptsUsed: nextAttempts
        },
        meta: params.meta
      });

      return { success: false, error: 'کد تایید اشتباه است' };
    }

    const verifiedAt = new Date();

    await prisma.$transaction(async (tx) => {
      const currentContract = await lockOrdinaryContract(tx, session.contractId);
      const currentSession = await tx.contractPublicConfirmation.findUnique({ where: { id: session.id } });
      if (!currentSession || currentSession.status !== 'PENDING' || currentSession.otpCodeHash !== codeHash
        || currentSession.linkExpiresAt < verifiedAt || currentSession.otpExpiresAt < verifiedAt
        || currentSession.attemptsUsed >= currentSession.maxAttempts) throw new Error('این نشست تایید دیگر قابل استفاده نیست');
      if (isOrdinaryCommercialFlow(currentContract)) {
        await markCustomerAcceptance(tx, { contractId: session.contractId, revision: currentSession.commercialRevision ?? -1,
          actorId: session.createdBy || currentContract.createdBy, method: 'DIGITAL', sessionId: session.id });
      }
      await tx.contractPublicConfirmation.update({
        where: { id: session.id },
        data: {
          attemptsUsed: nextAttempts,
          status: 'VERIFIED',
          verifiedAt
        }
      });

      if (!isOrdinaryCommercialFlow(currentContract)) await tx.salesContract.update({
        where: { id: session.contractId },
        data: {
          status: 'APPROVED',
          approvedBy: null,
          signatures: {
            ...((session.contract.signatures as Record<string, unknown>) || {}),
            digitalConfirmation: {
              status: 'VERIFIED',
              verifiedAt: verifiedAt.toISOString(),
              sessionId: session.id,
              phoneNumber: session.phoneNumber
            }
          }
        }
      });

      await provisionApprovedSalesContractCustomer(tx, {
        contractId: session.contractId,
        approvedAt: verifiedAt,
        actorId: `customer-confirmation:${session.id}`,
      });

      await tx.contractConfirmationAuditLog.create({
        data: {
          contractId: session.contractId,
          sessionId: session.id,
          eventType: 'OTP_VERIFIED',
          ipAddress: params.meta?.ipAddress || null,
          userAgent: params.meta?.userAgent || null,
          acceptLanguage: params.meta?.acceptLanguage || null,
          deviceFingerprint: params.meta?.deviceFingerprint || null,
          referrer: params.meta?.referrer || null,
          eventPayloadJson: {
            attemptsUsed: nextAttempts
          },
          eventHash: hashValue(`${session.contractId}:OTP_VERIFIED:${verifiedAt.toISOString()}`)
        }
      });
    });

    return {
      success: true,
      data: {
        contractId: session.contractId,
        status: (await prisma.salesContract.findUnique({ where: { id: session.contractId }, select: { status: true } }))!.status,
        verifiedAt: verifiedAt.toISOString()
      }
    };
  }

  async verifyPublicOtpByManualLookup(params: {
    contractNumber: string;
    phoneNumber: string;
    code: string;
    meta?: RequestEvidenceMeta;
  }) {
    const partner = await this.partnerOutput?.verifyPublicOtpByManualLookup(params);
    if (partner !== undefined) return partner;
    const lookup = await this.findSessionByContractAndPhone(
      params.contractNumber,
      params.phoneNumber
    );

    if (!lookup.success || !lookup.session) {
      return { success: false, error: lookup.error || 'قرارداد قابل تایید یافت نشد' };
    }

    return this.verifySessionOtp({
      session: lookup.session,
      code: params.code,
      meta: params.meta
    });
  }

  async rejectPublicContract(params: { token: string; meta?: RequestEvidenceMeta }) {
    const partner = await this.partnerOutput?.rejectPublicContract(params);
    return partner ?? { success: false, error: 'رد مستقیم برای این قرارداد فعال نیست' };
  }

  private async verifySessionOtp(params: {
    session: any;
    code: string;
    meta?: RequestEvidenceMeta;
  }) {
    const { session } = params;

    if (session.status !== 'PENDING') {
      return { success: false, error: 'این نشست تایید دیگر قابل استفاده نیست' };
    }

    if (session.linkExpiresAt < new Date()) {
      await prisma.contractPublicConfirmation.update({
        where: { id: session.id },
        data: { status: 'EXPIRED' }
      });
      return { success: false, error: 'مهلت تایید قرارداد به پایان رسیده است' };
    }

    await createAuditLog({
      contractId: session.contractId,
      sessionId: session.id,
      eventType: 'OTP_SUBMITTED',
      eventPayloadJson: {
        codeLength: params.code.length
      },
      meta: params.meta
    });

    if (session.otpExpiresAt < new Date()) {
      return { success: false, error: 'مهلت کد تایید به پایان رسیده است' };
    }

    if (session.attemptsUsed >= session.maxAttempts) {
      return { success: false, error: 'تعداد تلاش‌های مجاز به پایان رسیده است' };
    }

    const nextAttempts = session.attemptsUsed + 1;
    const codeHash = hashValue(params.code.trim());

    if (codeHash !== session.otpCodeHash) {
      await prisma.contractPublicConfirmation.updateMany({
        where: { id: session.id, status: 'PENDING', attemptsUsed: session.attemptsUsed },
        data: {
          attemptsUsed: nextAttempts,
          status: nextAttempts >= session.maxAttempts ? 'EXPIRED' : 'PENDING'
        }
      });

      await createAuditLog({
        contractId: session.contractId,
        sessionId: session.id,
        eventType: 'OTP_FAILED',
        eventPayloadJson: {
          attemptsUsed: nextAttempts
        },
        meta: params.meta
      });

      return { success: false, error: 'کد تایید اشتباه است' };
    }

    const verifiedAt = new Date();

    await prisma.$transaction(async (tx) => {
      const currentContract = await lockOrdinaryContract(tx, session.contractId);
      const currentSession = await tx.contractPublicConfirmation.findUnique({ where: { id: session.id } });
      if (!currentSession || currentSession.status !== 'PENDING' || currentSession.otpCodeHash !== codeHash
        || currentSession.linkExpiresAt < verifiedAt || currentSession.otpExpiresAt < verifiedAt
        || currentSession.attemptsUsed >= currentSession.maxAttempts) throw new Error('این نشست تایید دیگر قابل استفاده نیست');
      if (isOrdinaryCommercialFlow(currentContract)) {
        await markCustomerAcceptance(tx, { contractId: session.contractId, revision: currentSession.commercialRevision ?? -1,
          actorId: session.createdBy || currentContract.createdBy, method: 'DIGITAL', sessionId: session.id });
      }
      await tx.contractPublicConfirmation.update({
        where: { id: session.id },
        data: {
          attemptsUsed: nextAttempts,
          status: 'VERIFIED',
          verifiedAt
        }
      });

      if (!isOrdinaryCommercialFlow(currentContract)) await tx.salesContract.update({
        where: { id: session.contractId },
        data: {
          status: 'APPROVED',
          approvedBy: null,
          signatures: {
            ...((session.contract.signatures as Record<string, unknown>) || {}),
            digitalConfirmation: {
              status: 'VERIFIED',
              verifiedAt: verifiedAt.toISOString(),
              sessionId: session.id,
              phoneNumber: session.phoneNumber
            }
          }
        }
      });

      await provisionApprovedSalesContractCustomer(tx, {
        contractId: session.contractId,
        approvedAt: verifiedAt,
        actorId: `customer-confirmation:${session.id}`,
      });

      await tx.contractConfirmationAuditLog.create({
        data: {
          contractId: session.contractId,
          sessionId: session.id,
          eventType: 'OTP_VERIFIED',
          ipAddress: params.meta?.ipAddress || null,
          userAgent: params.meta?.userAgent || null,
          acceptLanguage: params.meta?.acceptLanguage || null,
          deviceFingerprint: params.meta?.deviceFingerprint || null,
          referrer: params.meta?.referrer || null,
          eventPayloadJson: {
            attemptsUsed: nextAttempts
          },
          eventHash: hashValue(`${session.contractId}:OTP_VERIFIED:${verifiedAt.toISOString()}`)
        }
      });
    });

    return {
      success: true,
      data: {
        contractId: session.contractId,
        status: (await prisma.salesContract.findUnique({ where: { id: session.contractId }, select: { status: true } }))!.status,
        verifiedAt: verifiedAt.toISOString()
      }
    };
  }

  async resendFromPublicToken(params: { token: string; meta?: RequestEvidenceMeta }) {
    const partner = await this.partnerOutput?.resendFromPublicToken(params);
    if (partner !== undefined) return partner;
    const tokenHash = hashValue(params.token);
    const session = await prisma.contractPublicConfirmation.findUnique({
      where: { tokenHash },
      select: {
        contractId: true,
        status: true,
        linkExpiresAt: true
      }
    });

    if (!session) {
      return { success: false, error: 'لینک تایید معتبر نیست' };
    }

    if (session.status !== 'PENDING') {
      return { success: false, error: 'این لینک دیگر قابل استفاده نیست' };
    }

    if (session.linkExpiresAt < new Date()) {
      return { success: false, error: 'مهلت لینک تایید به پایان رسیده است' };
    }

    return this.sendForConfirmation({
      contractId: session.contractId,
      requestedBy: 'public-resend',
      resend: true,
      explicitToken: params.token,
      recipientPhoneNumber: (await prisma.contractPublicConfirmation.findUniqueOrThrow({ where: { tokenHash } })).phoneNumber,
      publicResend: true,
      meta: params.meta
    });
  }

  async resendFromManualLookup(params: {
    contractNumber: string;
    phoneNumber: string;
    meta?: RequestEvidenceMeta;
  }) {
    const partner = await this.partnerOutput?.resendFromManualLookup(params);
    if (partner !== undefined) return partner;
    const lookup = await this.findSessionByContractAndPhone(
      params.contractNumber,
      params.phoneNumber
    );

    if (!lookup.success || !lookup.session) {
      return { success: false, error: lookup.error || 'قرارداد قابل تایید یافت نشد' };
    }

    return this.sendForConfirmation({
      contractId: lookup.session.contractId,
      requestedBy: 'public-manual-resend',
      resend: true,
      recipientPhoneNumber: lookup.session.phoneNumber,
      publicResend: true,
      meta: params.meta
    });
  }

  async cancelContract(params: {
    contractId: string;
    requestedBy: string;
    canCancelApproved: boolean;
    meta?: RequestEvidenceMeta;
    transaction?: Prisma.TransactionClient;
    wasQualifyingCrmSaleBeforeEdit?: boolean;
  }): Promise<any> {
    const client = params.transaction || prisma;
    if (params.transaction) {
      const ordinary = await client.salesContract.findUnique({ where: { id: params.contractId } });
      if (ordinary?.partnerKind || ordinary?.partnerCaseId) throw new Error('Access denied');
    }
    const partner = params.transaction ? undefined : await this.partnerOutput?.cancelContract(params);
    if (partner !== undefined) return partner;
    if (!params.transaction) return prisma.$transaction(tx => this.cancelContract({ ...params, transaction: tx }));
    await client.$queryRaw(Prisma.sql`SELECT "id" FROM "sales_contracts" WHERE "id" = ${params.contractId} FOR UPDATE`);
    const contract = await client.salesContract.findUnique({
      where: { id: params.contractId }
    });

    if (!contract) {
      return { success: false, error: 'قرارداد یافت نشد' };
    }

    if (contract.status === 'APPROVED' && !params.canCancelApproved) {
      return {
        success: false,
        error: 'این قرارداد تایید شده است و بدون دسترسی ویژه قابل لغو نیست'
      };
    }

    if (contract.status === 'CANCELLED') {
      return { success: true, data: { contractId: contract.id, status: contract.status } };
    }

    const cancellationAt = new Date();
    const commitCancellation = async (tx: Prisma.TransactionClient) => {
      const reportingEventSourceKey = await recordContractCancellation(
        tx,
        contract.id,
        params.requestedBy,
        cancellationAt
      );
      await tx.salesContract.update({
        where: { id: contract.id },
        data: {
          status: 'CANCELLED',
          signatures: {
            ...((contract.signatures as Record<string, unknown>) || {}),
            cancellation: {
              by: params.requestedBy,
              at: cancellationAt.toISOString(),
              previousStatus: contract.status,
              ...(params.wasQualifyingCrmSaleBeforeEdit || isQualifyingCrmSale(contract) ? { crmQualifyingSale: true } : {}),
              reportingEventSourceKey
            }
          }
        }
      });

      await tx.contractPublicConfirmation.updateMany({
        where: {
          contractId: contract.id,
          status: 'PENDING'
        },
        data: {
          status: 'CANCELLED',
          cancelledAt: new Date()
        }
      });
      await releaseContractAdvanceWithin(tx, { contractId: contract.id, actorId: params.requestedBy, kind: 'CANCELLATION' });
      await enqueueContractCancellationNotice(tx, { contractId: contract.id,
        eventKey: `ordinary-cancel:${crypto.randomUUID()}`, at: cancellationAt });
    };
    if (params.transaction) await commitCancellation(params.transaction);
    else await prisma.$transaction(commitCancellation);

    await createAuditLog({
      contractId: contract.id,
      eventType: 'CONTRACT_CANCELLED',
      eventPayloadJson: {
        cancelledBy: params.requestedBy,
        previousStatus: contract.status
      },
      meta: params.meta
    }, client);

    return {
      success: true,
      data: {
        contractId: contract.id,
        status: 'CANCELLED'
      }
    };
  }

}

export const contractConfirmationService = new ContractConfirmationService(createPrismaPartnerConfirmationHooks());
