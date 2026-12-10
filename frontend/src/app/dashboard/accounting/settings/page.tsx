'use client';
import { useEffect, useState } from 'react';
import { FaSave, FaSync } from 'react-icons/fa';
import { ErpField, ErpInlineState, ErpInput, ErpLoading, ErpPage, ErpSection } from '@/components/erp';
import { accountingAPI } from '@/lib/api';


export default function AccountingSettingsPage() {
  const [settings, setSettings] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'error' | 'success'; title: string } | null>(null);
  const [fresh, setFresh] = useState(false);
  const canEdit = fresh && !saving && Boolean(settings?.actionAvailability?.edit?.enabled);

  const loadSettings = async () => {
    try {
      setLoading(true);
      setFresh(false);
      setNotice(null);
      const response = await accountingAPI.getSettings();
      if (!response.data.success) throw new Error();
      setSettings(response.data.data);
      setFresh(true);
    } catch (error) {
      const status = (error as { response?: { status?: number } }).response?.status;
      if (status === 401 || status === 403) setSettings(null);
      setNotice({ kind: 'error', title: 'دریافت تنظیمات حسابداری ناموفق بود. برای بررسی دوباره، به‌روزرسانی را بزنید.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSettings();
  }, []);

  const updateField = (field: string, value: string) => {
    setSettings((current: any) => ({ ...current, [field]: value }));
  };

  const saveSettings = async () => {
    if (!canEdit) return;
    try {
      setSaving(true);
      setNotice(null);
      const response = await accountingAPI.updateSettings(settings);
      if (!response.data.success) throw new Error();
      setSettings((current: any) => ({
        ...response.data.data,
        actionAvailability: current?.actionAvailability,
      }));
      setNotice({ kind: 'success', title: 'تنظیمات حسابداری ذخیره شد.' });
    } catch (error) {
      const status = (error as { response?: { status?: number } }).response?.status;
      if (status === 401 || status === 403) setSettings(null);
      setFresh(false);
      setNotice({ kind: 'error', title: 'ذخیره تنظیمات تأیید نشد. برای بررسی وضعیت فعلی، به‌روزرسانی را بزنید.' });
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <ErpLoading />;

  return (
    <ErpPage appearance="glass"
      eyebrow="حسابداری"
      title="تنظیمات حسابداری"
      actions={[
        { label: 'به‌روزرسانی', icon: FaSync, onClick: loadSettings, disabled: saving, tone: 'neutral' },
        ...(fresh && settings?.actionAvailability?.edit?.enabled ? [{ label: saving ? 'در حال ذخیره...' : 'ذخیره', icon: FaSave, onClick: saveSettings, tone: 'primary' as const, variant: 'solid' as const, disabled: saving }] : []),
      ]}
    >
      {notice && <ErpInlineState {...notice} />}
      {settings && <>
      <ErpSection title="پروفایل مالیاتی شرکت">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <ErpField label="کد اقتصادی">
            <ErpInput disabled={!canEdit} value={settings?.companyEconomicCode || ''} onChange={(event) => updateField('companyEconomicCode', event.target.value)} />
          </ErpField>
          <ErpField label="شناسه ملی">
            <ErpInput disabled={!canEdit} value={settings?.companyNationalId || ''} onChange={(event) => updateField('companyNationalId', event.target.value)} />
          </ErpField>
          <ErpField label="کد شعبه">
            <ErpInput disabled={!canEdit} value={settings?.branchCode || ''} onChange={(event) => updateField('branchCode', event.target.value)} />
          </ErpField>
          <ErpField label="شناسه یکتای حافظه مالیاتی">
            <ErpInput disabled={!canEdit} value={settings?.fiscalMemoryId || ''} onChange={(event) => updateField('fiscalMemoryId', event.target.value)} />
          </ErpField>
        </div>
      </ErpSection>

      <ErpSection title="پیش‌فرض‌های صورتحساب و دریافتنی">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          <ErpField label="نرخ ارزش افزوده پیش‌فرض">
            <ErpInput disabled={!canEdit} type="number" value={settings?.defaultVatRate || ''} onChange={(event) => updateField('defaultVatRate', event.target.value)} />
          </ErpField>
          <ErpField label="واحد پول پیش‌فرض">
            <ErpInput disabled={!canEdit} value={settings?.defaultCurrency || 'TOMAN'} onChange={(event) => updateField('defaultCurrency', event.target.value)} />
          </ErpField>
          <ErpField label="پیشوند شماره صورتحساب">
            <ErpInput disabled={!canEdit} value={settings?.invoiceNumberPrefix || ''} onChange={(event) => updateField('invoiceNumberPrefix', event.target.value)} />
          </ErpField>
          <ErpField label="مهلت پیش‌فرض دریافتنی">
            <ErpInput disabled={!canEdit} type="number" value={settings?.defaultInvoiceDueDays || 0} onChange={(event) => updateField('defaultInvoiceDueDays', event.target.value)} />
          </ErpField>
        </div>
      </ErpSection>
      </>}
    </ErpPage>
  );
}
