'use client';
import { useState } from 'react';
import { FaUndo } from 'react-icons/fa';
import { useAuth } from '@/contexts/AuthContext';
import { ErpLoading, ErpButton, ErpCheckbox, ErpField, ErpInlineState, ErpInput, ErpPage, ErpSearchableSelect, ErpSection } from '@/components/erp';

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
  sessionTimeout: string;
}

const defaultSettings: SystemSettings = {
  companyName: 'Sabalan Stone',
  companyNamePersian: 'سنگ سبلان',
  defaultCurrency: 'IRR',
  defaultLanguage: 'fa',
  timezone: 'Asia/Tehran',
  dateFormat: 'jalali',
  contractNumberPrefix: 'SAB',
  emailNotifications: true,
  smsNotifications: false,
  autoBackup: true,
  sessionTimeout: '30',
};


function SettingsPreview() {
  const [settings, setSettings] = useState<SystemSettings>(defaultSettings);
  const handleReset = () => setSettings(defaultSettings);

  return (
    <ErpPage
      eyebrow="مدیریت سیستم · پیش‌نمایش"
      title="تنظیمات سیستم"
    >
      <ErpInlineState
        kind="empty"
        title="این مقادیر نمونه‌اند. تغییرات ذخیره نمی‌شوند و روی سامانه اثری ندارند."
      />

      <ErpSection title="اطلاعات شرکت">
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
              onChange={(event) => setSettings({ ...settings, sessionTimeout: event.target.value })}
            />
          </ErpField>
        </div>
      </ErpSection>

      <ErpButton label="بازنشانی مقادیر نمونه" onClick={handleReset} icon={FaUndo} tone="neutral" variant="outline" />
    </ErpPage>
  );
}

export default function AdminSettingsPage() {
  const { user, loading } = useAuth();
  if (loading) return <ErpLoading />;
  if (user?.role !== 'ADMIN') return <ErpInlineState kind="permission" title="دسترسی به تنظیمات سیستم ندارید." />;
  return <SettingsPreview key={user.id} />;
}
