'use client';
import { useState } from 'react';
import { FaCog, FaInfoCircle, FaSave, FaUndo } from 'react-icons/fa';
import { ErpButton, ErpCheckbox, ErpField, ErpInlineState, ErpInput, ErpPage, ErpSearchableSelect, ErpSection } from '@/components/erp';

interface SystemSettings {
  companyName: string;
  companyNamePersian: string;
  defaultCurrency: string;
  defaultLanguage: string;
  timezone: string;
  dateFormat: string;
  contractNumberPrefix: string;
  emailNotifications: boolean;
  smsNotifications: boolean;
  autoBackup: boolean;
  sessionTimeout: number;
}

const defaultSettings: SystemSettings = {
  companyName: 'Soblan Stone',
  companyNamePersian: 'سنگ سبلان',
  defaultCurrency: 'IRR',
  defaultLanguage: 'fa',
  timezone: 'Asia/Tehran',
  dateFormat: 'jalali',
  contractNumberPrefix: 'SAB',
  emailNotifications: true,
  smsNotifications: false,
  autoBackup: true,
  sessionTimeout: 30,
};


export default function AdminSettingsPage() {
  const [settings, setSettings] = useState<SystemSettings>(defaultSettings);
  const [loading, setLoading] = useState(false);
  const [saved, setSaved] = useState(false);

  const handleSave = async () => {
    setLoading(true);
    try {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (error) {
      console.error('Error saving settings:', error);
    } finally {
      setLoading(false);
    }
  };

  const handleReset = () => {
    setSettings(defaultSettings);
  };

  return (
    <ErpPage
      eyebrow="مدیریت سیستم"
      title="تنظیمات سیستم"
      actions={[
        { label: loading ? 'در حال ذخیره...' : 'ذخیره تنظیمات', onClick: handleSave, icon: FaSave, tone: 'primary', variant: 'solid', disabled: loading },
        { label: 'بازنشانی', onClick: handleReset, icon: FaUndo, tone: 'neutral', variant: 'outline' },
      ]}
    >
      {saved && <ErpInlineState kind="success" title="تنظیمات با موفقیت ذخیره شد" />}

      <ErpSection title="اطلاعات شرکت" actions={[]}>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <ErpField label="نام شرکت (انگلیسی)">
            <ErpInput type="text" value={settings.companyName} onChange={(event) => setSettings({ ...settings, companyName: event.target.value })} />
          </ErpField>
          <ErpField label="نام شرکت (فارسی)">
            <ErpInput type="text" value={settings.companyNamePersian} onChange={(event) => setSettings({ ...settings, companyNamePersian: event.target.value })} />
          </ErpField>
          <ErpField label="پیشوند شماره قرارداد">
            <ErpInput type="text" value={settings.contractNumberPrefix} onChange={(event) => setSettings({ ...settings, contractNumberPrefix: event.target.value })} />
          </ErpField>
        </div>
      </ErpSection>

      <ErpSection title="تنظیمات سیستم">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          <ErpField label="واحد پول">
            <ErpSearchableSelect aria-label="واحد پول" searchable={false} value={settings.defaultCurrency} onChange={(event) => setSettings({ ...settings, defaultCurrency: event.target.value })}>
              <option value="IRR">ریال (IRR)</option>
              <option value="USD">دلار (USD)</option>
              <option value="EUR">یورو (EUR)</option>
            </ErpSearchableSelect>
          </ErpField>
          <ErpField label="زبان پیش‌فرض">
            <ErpSearchableSelect aria-label="زبان پیش‌فرض" searchable={false} value={settings.defaultLanguage} onChange={(event) => setSettings({ ...settings, defaultLanguage: event.target.value })}>
              <option value="fa">فارسی</option>
              <option value="en">انگلیسی</option>
            </ErpSearchableSelect>
          </ErpField>
          <ErpField label="منطقه زمانی">
            <ErpSearchableSelect aria-label="منطقه زمانی" searchable={false} value={settings.timezone} onChange={(event) => setSettings({ ...settings, timezone: event.target.value })}>
              <option value="Asia/Tehran">تهران (UTC+3:30)</option>
              <option value="UTC">UTC</option>
              <option value="America/New_York">نیویورک (UTC-5)</option>
            </ErpSearchableSelect>
          </ErpField>
          <ErpField label="قالب تاریخ">
            <ErpSearchableSelect aria-label="قالب تاریخ" searchable={false} value={settings.dateFormat} onChange={(event) => setSettings({ ...settings, dateFormat: event.target.value })}>
              <option value="jalali">شمسی (جلالی)</option>
              <option value="gregorian">میلادی</option>
            </ErpSearchableSelect>
          </ErpField>
        </div>
      </ErpSection>

      <ErpSection title="اعلان‌ها و امنیت">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_260px]">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {[
              ['emailNotifications', 'اعلان ایمیلی'],
              ['smsNotifications', 'اعلان پیامکی'],
              ['autoBackup', 'پشتیبان‌گیری خودکار'],
            ].map(([key, label]) => (
              <ErpCheckbox
                key={key}
                label={label}
                checked={Boolean(settings[key as keyof SystemSettings])}
                onChange={(event) => setSettings({ ...settings, [key]: event.target.checked })}
              />
            ))}
          </div>
          <ErpField label="مهلت نشست کاربر (دقیقه)">
            <ErpInput
              type="number"
              min="5"
              max="480"
              value={settings.sessionTimeout}
              onChange={(event) => setSettings({ ...settings, sessionTimeout: parseInt(event.target.value, 10) })}
            />
          </ErpField>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2 text-sm text-[var(--sds-text-secondary)] dark:text-[var(--sds-text-muted)]">
          <FaInfoCircle className="h-4 w-4" />
          <span>این صفحه هنوز از داده شبیه‌سازی‌شده استفاده می‌کند؛ فقط پوسته و خوانایی آن به الگوی ERP منتقل شده است.</span>
        </div>
      </ErpSection>

      <div className="flex flex-wrap gap-2">
        <ErpButton label={loading ? 'در حال ذخیره...' : 'ذخیره تنظیمات'} onClick={handleSave} icon={FaCog} tone="primary" variant="solid" disabled={loading} />
        <ErpButton label="بازنشانی" onClick={handleReset} icon={FaUndo} tone="neutral" variant="outline" />
      </div>
    </ErpPage>
  );
}
