/**
 * SMS Service for sms.ir API Integration
 * Handles sending verification codes via sms.ir RESTful API
 */

import axios from 'axios';
import dns from 'dns';
import http from 'http';
import https from 'https';
import type { LookupFunction } from 'net';
import { captureLocalDispatchSms } from './localDispatchSmsInbox';
import { resolveHiringInvitationTemplate } from './hiringSmsTemplate';
import { trackSmsSubmission } from './smsTracking';

interface SendVerificationCodeResponse {
  status: number;
  message: string;
  data?: {
    messageId: number;
    cost?: number;
  };
}

export interface SmsTemplateParameter {
  name: string;
  value: string;
}

const assertSixDigitHiringCode = (code: string, label: string) => {
  if (!/^\d{6}$/.test(code)) throw new Error(`${label} must contain exactly six digits.`);
};

export const buildHiringInvitationTemplateParameters = (code: string): SmsTemplateParameter[] => {
  assertSixDigitHiringCode(code, 'Hiring invitation access code');
  return [{ name: 'CODE', value: code }];
};

export const buildHiringCorrectionTemplateParameters = (
  details: string,
  code: string,
): SmsTemplateParameter[] => {
  const normalizedDetails = String(details || '').trim();
  if (!normalizedDetails) throw new Error('Hiring correction details are required.');
  assertSixDigitHiringCode(code, 'Hiring correction access code');
  return [
    { name: 'DETAILS', value: normalizedDetails },
    { name: 'CODE', value: code },
  ];
};

const SMS_PARAMETER_LIMIT = 25;

export type SmsSendResult = {
  success: boolean;
  submissionSkipped?: boolean;
  messageId?: number;
  error?: string;
  rawResponse?: unknown;
  failureKind?: 'PROVIDER_REJECTION' | 'HTTP' | 'NETWORK';
  httpStatus?: number;
  errorCode?: string;
};

export const buildHiringOfferTemplateParameters = (code: string): SmsTemplateParameter[] => {
  assertSixDigitHiringCode(code, 'Hiring offer access code');
  return [{ name: 'CODE', value: code }];
};

export const buildDispatchConfirmationOtpTemplateParameters = (
  dispatchNumber: string,
  code: string
): SmsTemplateParameter[] => {
  const normalizedDispatchNumber = String(dispatchNumber || '').trim();
  if (!normalizedDispatchNumber) throw new Error('Dispatch number is required for driver OTP delivery.');
  if (!/^\d{6}$/.test(code)) throw new Error('Dispatch confirmation code must contain exactly six digits.');
  return [
    { name: 'DISPATCHNUMBER', value: normalizedDispatchNumber },
    { name: 'CODE', value: code },
  ];
};

export const buildDispatchExitTemplateParameters = (
  dispatchNumber: string,
  vehiclePlate: string
): SmsTemplateParameter[] => {
  const normalizedDispatchNumber = String(dispatchNumber || '').trim();
  const normalizedVehiclePlate = String(vehiclePlate || '').trim();
  if (!normalizedDispatchNumber) throw new Error('Dispatch number is required for exit notification.');
  if (!normalizedVehiclePlate) throw new Error('Vehicle plate is required for exit notification.');
  return [
    { name: 'DNO', value: normalizedDispatchNumber },
    { name: 'PLATE', value: normalizedVehiclePlate },
  ];
};

export const buildSalesInvoiceBuyerTemplateParameters = (
  invoiceNumber: string,
  token: string,
  code: string,
): SmsTemplateParameter[] => {
  if (!invoiceNumber.trim() || invoiceNumber.length > SMS_PARAMETER_LIMIT) throw new Error('Invalid buyer invoice number.');
  if (!/^[A-Za-z0-9_-]{22}$/.test(token)) throw new Error('Invalid buyer invoice link token.');
  if (!/^\d{6}$/.test(code)) throw new Error('Invalid buyer invoice code.');
  return [
    { name: 'INVOICENO', value: invoiceNumber },
    { name: 'TOKEN', value: token },
    { name: 'CODE', value: code },
  ];
};

function parameterLimitFailure(name: string): SmsSendResult {
  return {
    success: false,
    submissionSkipped: true,
    errorCode: 'SMS_PARAMETER_LIMIT',
    error: `SMS_PARAMETER_LIMIT: مقدار ${name} در پیامک نباید بیشتر از ${SMS_PARAMETER_LIMIT} نویسه باشد.`,
  };
}

function maskPhoneNumber(phoneNumber: string): string {
  if (phoneNumber.length <= 4) {
    return '****';
  }

  return `${phoneNumber.slice(0, 4)}***${phoneNumber.slice(-2)}`;
}

class SmsService {
  private apiKey: string;
  private apiUrl: string;
  private templateId: number;
  private contractConfirmationTemplateId: number;
  private contractCancellationTemplateId: number;
  private hiringInvitationTemplateId: number;
  private hiringCorrectionTemplateId: number;
  private hiringOfferTemplateId: number;
  private dispatchConfirmationOtpTemplateId: number;
  private dispatchExitTemplateId: number;
  private dispatchExitManualRetryTemplateId: number;
  private salesInvoiceBuyerTemplateId: number;
  private dispatchDeliveryReceiptTemplateId: number;
  private environment: string;
  private requestTimeoutMs: number;
  private dnsServers: string[];
  private httpAgent?: http.Agent;
  private httpsAgent?: https.Agent;

  constructor() {
    this.apiKey = process.env.SMS_IR_API_KEY || '';
    this.apiUrl = process.env.SMS_IR_API_URL || 'https://api.sms.ir/v1';
    this.templateId = parseInt(process.env.SMS_IR_TEMPLATE_ID || '135816', 10);
    this.contractConfirmationTemplateId = parseInt(
      process.env.SMS_IR_CONTRACT_CONFIRM_TEMPLATE_ID || '385075',
      10
    );
    this.contractCancellationTemplateId = Number(process.env.SMS_IR_CONTRACT_CANCEL_TEMPLATE_ID || '0');
    this.hiringInvitationTemplateId = resolveHiringInvitationTemplate(
      process.env.SMS_IR_HIRING_INVITATION_TEMPLATE_ID
    );
    this.hiringCorrectionTemplateId = parseInt(
      process.env.SMS_IR_HIRING_CORRECTION_TEMPLATE_ID || '763918',
      10
    );
    this.hiringOfferTemplateId = parseInt(
      process.env.SMS_IR_HIRING_OFFER_TEMPLATE_ID || '894291',
      10
    );
    this.dispatchConfirmationOtpTemplateId = parseInt(
      process.env.SMS_IR_DISPATCH_CONFIRM_OTP_TEMPLATE_ID || '173656',
      10
    );
    this.dispatchExitTemplateId = parseInt(
      process.env.SMS_IR_DISPATCH_EXIT_TEMPLATE_ID || '153829',
      10
    );
    // Older production environments pin the typo even when Compose defaults change.
    const retryTemplate = process.env.SMS_IR_DISPATCH_EXIT_MANUAL_RETRY_TEMPLATE_ID?.trim();
    this.dispatchExitManualRetryTemplateId = Number(!retryTemplate || retryTemplate === '3429496' ? '342946' : retryTemplate);
    this.salesInvoiceBuyerTemplateId = Number(process.env.SMS_IR_SALES_INVOICE_BUYER_TEMPLATE_ID || '0');
    this.dispatchDeliveryReceiptTemplateId = Number(process.env.SMS_IR_DISPATCH_DELIVERY_RECEIPT_TEMPLATE_ID || '0');
    this.environment = process.env.SMS_IR_ENVIRONMENT || 'sandbox';
    this.requestTimeoutMs = parseInt(process.env.SMS_IR_TIMEOUT_MS || '30000', 10);
    this.dnsServers = (process.env.SMS_IR_DNS_SERVERS || '')
      .split(',')
      .map((server) => server.trim())
      .filter(Boolean);

    if (this.dnsServers.length > 0) {
      const lookup = this.createDnsLookupWithFallback();
      this.httpAgent = new http.Agent({ lookup });
      this.httpsAgent = new https.Agent({ lookup });
      console.info('[sms.ir] DNS fallback configured', {
        dnsServers: this.dnsServers
      });
    }

    if (!this.apiKey) {
      console.warn('SMS_IR_API_KEY is not set in environment variables');
    }
  }

  private createDnsLookupWithFallback(): LookupFunction {
    const resolver = new dns.Resolver();
    resolver.setServers(this.dnsServers);

    return (hostname, options, callback) => {
      // Fall back while resolving the address, before the HTTP request can be sent.
      const fallback = (systemError: NodeJS.ErrnoException) => {
        const done = (error: NodeJS.ErrnoException | null, addresses: string[], family: number) => {
          if (error || !addresses.length) {
            callback(error ?? systemError, '');
          } else if (options.all) {
            callback(null, addresses.map(address => ({ address, family })));
          } else {
            callback(null, addresses[0], family);
          }
        };
        if (options.family === 6 || options.family === 'IPv6') {
          resolver.resolve6(hostname, (error, addresses) => done(error, addresses, 6));
          return;
        }
        resolver.resolve4(hostname, (ipv4Error, ipv4Addresses) => {
          if ((!ipv4Error && ipv4Addresses.length) || options.family === 4 || options.family === 'IPv4') {
            done(ipv4Error, ipv4Addresses, 4);
            return;
          }
          resolver.resolve6(hostname, (ipv6Error, ipv6Addresses) => {
            done(ipv6Error && (ipv4Error ?? ipv6Error), ipv6Addresses, 6);
          });
        });
      };

      if (options.all) {
        dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
          if (error) fallback(error);
          else callback(null, addresses);
        });
      } else {
        dns.lookup(hostname, { ...options, all: false }, (error, address, family) => {
          if (error) fallback(error);
          else callback(null, address, family);
        });
      }
    };
  }

  /**
   * Generate a 6-digit random verification code
   * @returns 6-digit code (100000-999999)
   */
  generateVerificationCode(): string {
    const min = 100000;
    const max = 999999;
    const code = Math.floor(Math.random() * (max - min + 1)) + min;
    return code.toString();
  }

  /**
   * Format phone number for sms.ir API
   * Removes spaces and ensures format is 09xxxxxxxxx
   * @param phoneNumber - Phone number to format
   * @returns Formatted phone number
   */
  private formatPhoneNumber(phoneNumber: string): string {
    // Remove all spaces and non-digit characters except leading +
    let formatted = phoneNumber.replace(/\s+/g, '').replace(/[^\d+]/g, '');
    
    // Remove leading + if present
    if (formatted.startsWith('+')) {
      formatted = formatted.substring(1);
    }
    
    // Remove leading 0 if present (Iranian numbers)
    if (formatted.startsWith('0')) {
      formatted = formatted.substring(1);
    }
    
    // Add country code if not present (Iran: 98)
    if (!formatted.startsWith('98')) {
      formatted = '98' + formatted;
    }
    
    // Remove leading 98 and add 0 for Iranian format
    if (formatted.startsWith('98') && formatted.length === 12) {
      formatted = '0' + formatted.substring(2);
    }
    
    // Ensure it starts with 09
    if (!formatted.startsWith('09')) {
      // If it's 9xxxxxxxxx, add 0
      if (formatted.startsWith('9') && formatted.length === 10) {
        formatted = '0' + formatted;
      } else {
        throw new Error('Invalid phone number format');
      }
    }
    
    return formatted;
  }

  /**
   * Send verification code via sms.ir API
   * @param phoneNumber - Recipient phone number
   * @param code - 6-digit verification code
   * @returns Promise with success status and messageId
   */
  async sendVerificationCode(
    phoneNumber: string,
    code: string
  ): Promise<SmsSendResult> {
    try {
      // Validate API key
      if (!this.apiKey) {
        throw new Error('SMS API key is not configured');
      }

      // Format phone number
      const formattedPhone = this.formatPhoneNumber(phoneNumber);

      // Prepare request
      return this.sendTemplate(formattedPhone, this.templateId, [
        {
          name: 'Code',
          value: code
        }
      ]);
    } catch (error: any) {
      console.error('SMS sending error:', error);
      
      // Handle axios errors
      if (error.response) {
        // API returned error response
        const errorMessage = error.response.data?.message || error.response.data?.error || 'SMS API error';
        return {
          success: false,
          error: errorMessage,
          rawResponse: error.response?.data
        };
      } else if (error.request) {
        // Request was made but no response received
        return {
          success: false,
          error: 'No response from SMS service'
        };
      } else {
        // Error in request setup
        return {
          success: false,
          error: error.message || 'Failed to send SMS'
        };
      }
    }
  }

  async sendContractConfirmationMessage(params: {
    phoneNumber: string;
    code: string;
    customerName: string;
    contractNumber: string;
  }): Promise<SmsSendResult> {
    if (this.environment === 'sandbox' && !this.apiKey) return { success: true };
    const formattedPhone = this.formatPhoneNumber(params.phoneNumber);
    return this.sendTemplate(formattedPhone, this.contractConfirmationTemplateId, [
      { name: 'Name', value: params.customerName.length > SMS_PARAMETER_LIMIT ? 'مشتری گرامی' : params.customerName },
      { name: 'ContractNumber', value: params.contractNumber },
      { name: 'Code', value: params.code }
    ]);
  }

  private missingTemplate(phone: string, error: string) {
    return trackSmsSubmission(0, this.formatPhoneNumber(phone), async () => ({
      success: false, submissionSkipped: true, errorCode: 'SMS_TEMPLATE_MISSING', error,
    }));
  }

  async sendContractCancellationMessage(params: { phoneNumber: string; contractNumber: string }): Promise<SmsSendResult> {
    if (this.environment === 'sandbox' && !this.apiKey) return { success: true };
    if (!Number.isSafeInteger(this.contractCancellationTemplateId) || this.contractCancellationTemplateId <= 0) {
      return this.missingTemplate(params.phoneNumber, 'قالب پیامک لغو قرارداد تنظیم نشده است.');
    }
    return this.sendTemplate(this.formatPhoneNumber(params.phoneNumber), this.contractCancellationTemplateId,
      [{ name: 'ContractNumber', value: params.contractNumber }]);
  }

  async sendHiringInvitation(params: {
    phoneNumber: string;
    code: string;
  }): Promise<{ success: boolean; messageId?: number; error?: string; rawResponse?: unknown }> {
    if (this.environment === 'sandbox' && !this.apiKey) {
      console.info('[sms.ir] sandbox hiring invitation', {
        mobile: maskPhoneNumber(params.phoneNumber)
      });
      return { success: true };
    }
    const formattedPhone = this.formatPhoneNumber(params.phoneNumber);
    return this.sendTemplate(formattedPhone, this.hiringInvitationTemplateId, [
      ...buildHiringInvitationTemplateParameters(params.code)
    ]);
  }

  async sendHiringCorrection(params: {
    phoneNumber: string;
    details: string;
    replacementCode: string;
  }): Promise<{ success: boolean; messageId?: number; error?: string; rawResponse?: unknown }> {
    if (this.environment === 'sandbox' && !this.apiKey) return { success: true };
    if (!Number.isInteger(this.hiringCorrectionTemplateId) || this.hiringCorrectionTemplateId <= 0) {
      return { success: false, error: 'قالب پیامک درخواست اصلاح استخدام تنظیم نشده است.' };
    }
    const formattedPhone = this.formatPhoneNumber(params.phoneNumber);
    const parameters = buildHiringCorrectionTemplateParameters(params.details, params.replacementCode);
    return this.sendTemplate(formattedPhone, this.hiringCorrectionTemplateId, parameters);
  }

  async sendHiringOfferReady(params: {
    phoneNumber: string;
    code: string;
  }): Promise<{ success: boolean; messageId?: number; error?: string; rawResponse?: unknown }> {
    if (this.environment === 'sandbox' && !this.apiKey) return { success: true };
    if (!Number.isInteger(this.hiringOfferTemplateId) || this.hiringOfferTemplateId <= 0) {
      return { success: false, error: 'قالب پیامک آماده‌شدن پیشنهاد همکاری تنظیم نشده است.' };
    }
    return this.sendTemplate(
      this.formatPhoneNumber(params.phoneNumber),
      this.hiringOfferTemplateId,
      buildHiringOfferTemplateParameters(params.code)
    );
  }

  private async sendTemplate(
    formattedPhone: string,
    templateId: number,
    parameters: SmsTemplateParameter[]
  ): Promise<SmsSendResult> {
    return trackSmsSubmission(templateId, formattedPhone, () =>
      this.submitTemplate(formattedPhone, templateId, parameters));
  }

  private async submitTemplate(
    formattedPhone: string,
    templateId: number,
    parameters: SmsTemplateParameter[]
  ): Promise<SmsSendResult> {
    const invalid = parameters.find(parameter => parameter.value.length > SMS_PARAMETER_LIMIT);
    if (invalid) return parameterLimitFailure(invalid.name);
    try {
      console.info('[sms.ir] sending template SMS', {
        templateId,
        mobile: maskPhoneNumber(formattedPhone),
        parameterNames: parameters.map((parameter) => parameter.name)
      });

      const response = await axios.post<SendVerificationCodeResponse>(
        `${this.apiUrl}/send/verify`,
        {
          mobile: formattedPhone,
          templateId,
          parameters
        },
        {
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/plain',
            'x-api-key': this.apiKey
          },
          // A 307/308 can replay the POST after the first endpoint received it.
          maxRedirects: 0,
          timeout: this.requestTimeoutMs,
          httpAgent: this.httpAgent,
          httpsAgent: this.httpsAgent
        }
      );

      if (!Number.isInteger(response.data?.status) || (response.data.status === 1 &&
        (!Number.isSafeInteger(response.data.data?.messageId) || Number(response.data.data?.messageId) <= 0))) {
        return { success: false, failureKind: 'NETWORK', error: 'Unrecognized SMS submission response.' };
      }
      if (response.data.status === 1) {
        console.info('[sms.ir] template SMS accepted', {
          templateId,
          mobile: maskPhoneNumber(formattedPhone),
          messageId: response.data.data?.messageId
        });

        return {
          success: true,
          messageId: response.data.data?.messageId,
          rawResponse: response.data
        };
      }

      console.warn('[sms.ir] template SMS rejected', {
        templateId,
        mobile: maskPhoneNumber(formattedPhone),
        status: response.data.status,
        message: response.data.message
      });

      return {
        success: false,
        error: response.data.message || 'Failed to send SMS',
        rawResponse: response.data,
        failureKind: 'PROVIDER_REJECTION'
      };
    } catch (error: any) {
      if (error.response) {
        console.error('[sms.ir] template SMS request failed', {
          templateId,
          mobile: maskPhoneNumber(formattedPhone),
          status: error.response.status,
          message: error.response.data?.message || error.response.data?.error
        });

        return {
          success: false,
          error: error.response.data?.message || error.response.data?.error || 'SMS API error',
          rawResponse: error.response?.data,
          failureKind: 'HTTP',
          httpStatus: error.response.status
        };
      }

      console.error('[sms.ir] template SMS request failed', {
        templateId,
        mobile: maskPhoneNumber(formattedPhone),
        code: error.code,
        timeoutMs: this.requestTimeoutMs,
        dnsServers: this.dnsServers.length > 0 ? this.dnsServers : undefined,
        message: error.message
      });

      return {
        success: false,
        error: error.message || 'Failed to send SMS',
        failureKind: 'NETWORK',
        errorCode: error.code
      };
    }
  }

  async sendDispatchConfirmationOtp(params: { phoneNumber: string; dispatchNumber: string; code: string; expiresAt?: Date }): Promise<SmsSendResult> {
    if (captureLocalDispatchSms({ ...params, kind: 'DRIVER', reference: params.dispatchNumber })) return { success: true };
    if (this.environment === 'sandbox' && !this.apiKey) return { success: true, messageId: undefined };
    if (!Number.isInteger(this.dispatchConfirmationOtpTemplateId) || this.dispatchConfirmationOtpTemplateId <= 0) {
      return { success: false, error: 'Dispatch confirmation OTP template is not configured.' };
    }
    return this.sendTemplate(
      this.formatPhoneNumber(params.phoneNumber),
      this.dispatchConfirmationOtpTemplateId,
      buildDispatchConfirmationOtpTemplateParameters(params.dispatchNumber, params.code)
    );
  }

  async sendDispatchExitNotice(params: { phoneNumber: string; dispatchNumber: string; vehiclePlate: string }): Promise<SmsSendResult> {
    if (this.environment === 'sandbox' && !this.apiKey) return { success: true, messageId: undefined };
    if (!Number.isInteger(this.dispatchExitTemplateId) || this.dispatchExitTemplateId <= 0) {
      return { success: false, submissionSkipped: true, error: 'Dispatch exit SMS template is not configured.' };
    }
    return this.sendTemplate(
      this.formatPhoneNumber(params.phoneNumber),
      this.dispatchExitTemplateId,
      buildDispatchExitTemplateParameters(params.dispatchNumber, params.vehiclePlate)
    );
  }

  async sendDispatchDeliveryReceipt(params: {
    phoneNumber: string; reference: string; code: string; expiresAt: Date;
    driverName: string | null; vehiclePlate: string | null;
    projectName: string | null; invoiceNumber: string | null;
  }): Promise<SmsSendResult> {
    if (!/^\d{6}(?:\d{2})?$/.test(params.code)) return { success: false, submissionSkipped: true, error: 'Invalid dispatch delivery code.' };
    if (captureLocalDispatchSms({ ...params, kind: 'DELIVERY_RECEIPT' })) return { success: true };
    if (this.environment === 'sandbox' && !this.apiKey) return { success: true };
    if (!Number.isSafeInteger(this.dispatchDeliveryReceiptTemplateId) || this.dispatchDeliveryReceiptTemplateId <= 0) {
      return this.missingTemplate(params.phoneNumber, 'Dispatch delivery receipt SMS template is not configured.');
    }
    const field = (value: string | null) => value?.replace(/[\s\u202A-\u202E\u2066-\u2069]+/gu, ' ').trim() || 'ثبت نشده';
    return this.sendTemplate(this.formatPhoneNumber(params.phoneNumber), this.dispatchDeliveryReceiptTemplateId, [
      { name: 'DRIVER', value: field(params.driverName) },
      { name: 'PLATE', value: field(params.vehiclePlate) },
      { name: 'PROJECT', value: field(params.projectName) },
      { name: 'INVOICENO', value: field(params.invoiceNumber) },
      { name: 'CODE', value: params.code },
    ]);
  }

  hasSalesInvoiceBuyerTemplate(): boolean {
    return Number.isSafeInteger(this.salesInvoiceBuyerTemplateId) && this.salesInvoiceBuyerTemplateId > 0;
  }

  async sendSalesInvoiceBuyerConfirmation(params: {
    phoneNumber: string; invoiceNumber: string; token: string; code: string; expiresAt?: Date;
  }): Promise<SmsSendResult> {
    if (!this.hasSalesInvoiceBuyerTemplate()) return this.missingTemplate(params.phoneNumber, 'Buyer invoice SMS template is not configured.');
    if (params.invoiceNumber.length > SMS_PARAMETER_LIMIT) {
      // The buyer parameter builder rejects this before reaching sendTemplate.
      return trackSmsSubmission(this.salesInvoiceBuyerTemplateId, this.formatPhoneNumber(params.phoneNumber),
        async () => parameterLimitFailure('INVOICENO'));
    }
    const parameters = buildSalesInvoiceBuyerTemplateParameters(params.invoiceNumber, params.token, params.code);
    if (captureLocalDispatchSms({ ...params, kind: 'BUYER', reference: params.invoiceNumber })) return { success: true };
    if (this.environment === 'sandbox' && !this.apiKey) return { success: true };
    return this.sendTemplate(this.formatPhoneNumber(params.phoneNumber), this.salesInvoiceBuyerTemplateId, parameters);
  }

  async sendDispatchExitManualRetryNotice(params: { phoneNumber: string; dispatchNumber: string; vehiclePlate: string }): Promise<SmsSendResult> {
    if (this.environment === 'sandbox' && !this.apiKey) return { success: true, messageId: undefined };
    if (!Number.isSafeInteger(this.dispatchExitManualRetryTemplateId) || this.dispatchExitManualRetryTemplateId <= 0) {
      return this.missingTemplate(params.phoneNumber, 'Dispatch exit manual-retry SMS template is not configured.');
    }
    return this.sendTemplate(
      this.formatPhoneNumber(params.phoneNumber),
      this.dispatchExitManualRetryTemplateId,
      buildDispatchExitTemplateParameters(params.dispatchNumber, params.vehiclePlate)
    );
  }

  async getDeliveryReport(messageId: number): Promise<{
    success: boolean;
    deliveryState?: number | null;
    deliveryDateTime?: number | null;
    error?: string;
    rawResponse?: unknown;
  }> {
    try {
      if (!this.apiKey) return { success: false, error: 'SMS API key is not configured' };
      const response = await axios.get(`${this.apiUrl}/send/${messageId}`, {
        headers: { Accept: 'application/json', 'x-api-key': this.apiKey },
        timeout: this.requestTimeoutMs,
        httpAgent: this.httpAgent,
        httpsAgent: this.httpsAgent
      });
      if (response.data?.status !== 1) {
        return { success: false, error: response.data?.message || 'SMS delivery report failed', rawResponse: response.data };
      }
      return {
        success: true,
        deliveryState: response.data?.data?.deliveryState ?? null,
        deliveryDateTime: response.data?.data?.deliveryDateTime ?? null,
        rawResponse: response.data
      };
    } catch (error: any) {
      return { success: false, error: error.response?.data?.message || error.message || 'SMS delivery report failed', rawResponse: error.response?.data };
    }
  }

  /**
   * Check if SMS service is configured
   * @returns true if API key is set
   */
  isConfigured(): boolean {
    return !!this.apiKey;
  }

  /**
   * Get current environment (sandbox or production)
   * @returns Environment string
   */
  getEnvironment(): string {
    return this.environment;
  }
}

// Export singleton instance
export const smsService = new SmsService();
export default smsService;
