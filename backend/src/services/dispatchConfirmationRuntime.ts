import { prisma } from '../lib/prisma';
import { DispatchConfirmationConflictError, DispatchConfirmationService } from './dispatchConfirmation';
import { DeterministicBiometricSimulator } from './biometricSimulator';
import { ProtectedTemplateVault } from './biometricTemplateVault';
import smsService from './smsService';
import { BiometricConnector } from './biometricProtocol';

export const simulatorEnabled = () => process.env.NODE_ENV !== 'production' && process.env.BIOMETRIC_CONNECTOR_MODE === 'simulator';
const unavailableConnector: BiometricConnector = { execute: async (command) => ({ commandId: command.commandId, operation: command.operation,
  availability: 'UNAVAILABLE', device: { model: 'UNCONFIGURED', serial: 'UNCONFIGURED', connectorVersion: 'none', sdkVersion: 'none' },
  captureQuality: { state: 'NOT_EVALUATED' }, liveness: { state: 'NOT_EVALUATED' }, match: { state: 'NOT_EVALUATED' },
  fallback: { goodQualityLiveNonMatchCount: 0, eligible: false }, errorCategory: 'INVALID_COMMAND', retryable: false }) };

export const templateVault = () => {
  const encodedKey = process.env.BIOMETRIC_TEMPLATE_KEY_BASE64 || '';
  const key = Buffer.from(encodedKey, 'base64');
  if (key.length !== 32) throw new DispatchConfirmationConflictError('Biometric template protection is not configured.');
  return new ProtectedTemplateVault({ activeKeyId: 'dispatch-v1', keys: { 'dispatch-v1': key } });
};
export const createDispatchConfirmationService = () => {
  const simulatorAllowed = simulatorEnabled();
  return new DispatchConfirmationService(prisma, { connector: simulatorAllowed ? new DeterministicBiometricSimulator() : unavailableConnector,
    vault: templateVault(),
    otpSecret: process.env.DISPATCH_CONFIRMATION_OTP_SECRET || '',
    sendOtp: async ({ phone, code, dispatchNumber, expiresAt }) => {
      const result = await smsService.sendDispatchConfirmationOtp({ phoneNumber: phone, code, dispatchNumber, expiresAt });
      if (!result.success) throw new Error(result.error || 'OTP delivery failed');
    } });
};
