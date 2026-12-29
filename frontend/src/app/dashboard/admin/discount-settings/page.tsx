'use client';
import { isAxiosError } from 'axios';
import { useEffect, useRef, useState } from 'react';
import { FaPercent, FaPlus, FaSave, FaTrash, FaUndo } from 'react-icons/fa';
import { ErpButton, ErpCheckbox, ErpEmptyState, ErpField, ErpInlineState, ErpLoading, ErpPage, ErpSection, ErpSheet } from '@/components/erp';
import FormattedNumberInput from '@/components/FormattedNumberInput';
import { salesAPI } from '@/lib/api';
import { formatDisplayNumber, formatPrice } from '@/lib/numberFormat';

interface DiscountRange {
  id: string;
  minAmount: number;
  maxAmount: number | null;
  maxDiscountPercent: number;
  isActive: boolean;
}

const emptyForm = {
  minAmount: 0,
  maxAmount: null as number | null,
  maxDiscountPercent: 0,
  isActive: true
};

type FieldErrors = Partial<Record<'minAmount' | 'maxAmount' | 'maxDiscountPercent', string>>;

const rangeLabel = (range: DiscountRange) =>
  formatPrice(range.minAmount, 'تومان') + ' تا ' + (range.maxAmount === null ? 'بدون سقف' : formatPrice(range.maxAmount, 'تومان'));

export default function ContractDiscountSettingsPage() {
  const [ranges, setRanges] = useState<DiscountRange[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [target, setTarget] = useState<DiscountRange | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const busy = useRef(false);
  // The dialog stays mounted briefly during its exit animation.
  const activeDelete = useRef<string | null>(null);

  const loadRanges = async () => {
    try {
      setLoading(true);
      setError(null);
      const response = await salesAPI.getDiscountRanges();
      if (response.data.success) {
        setRanges(response.data.data || []);
      }
    } catch (err) {
      setError((isAxiosError(err) && err.response?.data?.error) || 'خطا در دریافت بازه‌های تخفیف');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRanges();
  }, []);

  const resetForm = () => {
    setFieldErrors({});
    setForm(emptyForm);
    setEditingId(null);
    setError(null);
  };

  const handleEdit = (range: DiscountRange) => {
    setFieldErrors({});
    setError(null);
    setEditingId(range.id);
    setForm({
      minAmount: range.minAmount,
      maxAmount: range.maxAmount,
      maxDiscountPercent: range.maxDiscountPercent,
      isActive: range.isActive
    });
  };

  const handleSave = async () => {
    if (busy.current || target) return;
    busy.current = true;
    setFieldErrors({});
    try {
      setSaving(true);
      setError(null);
      const payload = {
        ...form,
        maxAmount: form.maxAmount && form.maxAmount > 0 ? form.maxAmount : null
      };
      if (editingId) {
        await salesAPI.updateDiscountRange(editingId, payload);
      } else {
        await salesAPI.createDiscountRange(payload);
      }
      resetForm();
      await loadRanges();
    } catch (err) {
      const data = isAxiosError(err) ? err.response?.data : undefined;
      const fields: FieldErrors = {};
      if (Array.isArray(data?.details)) {
        for (const detail of data.details) {
          const path: unknown = detail?.path;
          if (typeof detail?.msg === 'string' && (path === 'minAmount' || path === 'maxAmount' || path === 'maxDiscountPercent')) {
            fields[path] = detail.msg;
          }
        }
      }
      if (Object.keys(fields).length) setFieldErrors(fields);
      else setError(data?.error || 'خطا در ذخیره بازه تخفیف');
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  const selectDelete = (range: DiscountRange | null) => {
    if (busy.current) return;
    activeDelete.current = range?.id ?? null;
    setDeleteError('');
    setTarget(range);
  };

  const closeDelete = () => selectDelete(null);

  const confirmDelete = async () => {
    if (!target || activeDelete.current !== target.id || busy.current) return;
    busy.current = true;
    setDeleting(true);
    setDeleteError('');
    try {
      const response = await salesAPI.deleteDiscountRange(target.id);
      if (response.data?.success !== true) throw new Error('Deletion not confirmed');
      activeDelete.current = null;
      setTarget(null);
      setRanges(current => current.filter(range => range.id !== target.id));
      if (editingId === target.id) resetForm();
      await loadRanges();
    } catch (err) {
      const message = isAxiosError(err) && err.response?.data?.error;
      setDeleteError(message || 'حذف بازه تأیید نشد. فهرست را دوباره بررسی کنید.');
    } finally {
      busy.current = false;
      setDeleting(false);
    }
  };

  if (loading) return <ErpLoading />;

  return (
    <ErpPage
      eyebrow="مدیریت فروش"
      title="تنظیمات تخفیف قرارداد"
      description="بازه‌های مجاز تخفیف بر اساس جمع پایه محصولات سنگی قرارداد، به تومان."
      actions={[
        { label: editingId ? 'ذخیره تغییرات' : 'افزودن بازه', onClick: handleSave, icon: editingId ? FaSave : FaPlus, tone: 'primary', variant: 'solid', disabled: saving },
        { label: 'پاک کردن فرم', onClick: resetForm, icon: FaUndo, disabled: saving, tone: 'neutral', variant: 'outline' }
      ]}
    >
      {error && (
        <ErpSection className="border-[var(--sds-danger-border)] bg-[var(--sds-danger-surface)] dark:border-[var(--sds-danger-border)] dark:bg-[var(--sds-danger-surface)]">
          <p className="text-sm font-medium text-[var(--sds-danger)] dark:text-[var(--sds-danger)]">{error}</p>
        </ErpSection>
      )}

      <ErpSection title={editingId ? 'ویرایش بازه' : 'افزودن بازه'} description="حد پایین شامل بازه است و حد بالا شامل نمی‌شود. حد بالا می‌تواند خالی باشد.">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_auto]">
          <ErpField label="از مبلغ (تومان)" error={fieldErrors.minAmount}>
            <FormattedNumberInput value={form.minAmount} min={0} disabled={saving}
              onChange={value => {
                setForm({ ...form, minAmount: value || 0 });
                setFieldErrors({ maxDiscountPercent: fieldErrors.maxDiscountPercent });
              }} />
          </ErpField>
          <ErpField label="تا مبلغ (اختیاری)" error={fieldErrors.maxAmount}>
            <FormattedNumberInput value={form.maxAmount ?? 0} min={0} disabled={saving}
              onChange={value => {
                setForm({ ...form, maxAmount: value > 0 ? value : null });
                setFieldErrors({ maxDiscountPercent: fieldErrors.maxDiscountPercent });
              }} />
          </ErpField>
          <ErpField label="حداکثر درصد تخفیف" error={fieldErrors.maxDiscountPercent}>
            <FormattedNumberInput value={form.maxDiscountPercent} min={0} max={100} step={0.1} disabled={saving}
              onChange={value => {
                setForm({ ...form, maxDiscountPercent: value || 0 });
                setFieldErrors({ ...fieldErrors, maxDiscountPercent: undefined });
              }} />
          </ErpField>
          <ErpCheckbox label="فعال" className="sm:mt-6" checked={form.isActive} disabled={saving}
            onChange={event => setForm({ ...form, isActive: event.target.checked })} />
        </div>
      </ErpSection>

      <ErpSection title="بازه‌های تخفیف" description="بازه‌ها بر اساس مبلغ پایه محصولات مرتب شده‌اند.">
        {ranges.length === 0 ? (
          <ErpEmptyState icon={FaPercent} title="بازه‌ای تعریف نشده است" />
        ) : (
          <div className="divide-y divide-[var(--sds-border-default)]">
            {ranges.map(range => (
              <article key={range.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                <div className="min-w-0 [overflow-wrap:anywhere]">
                  <h3 className="sds-text-primary font-semibold">{rangeLabel(range)}</h3>
                  <p className="sds-text-secondary mt-1">
                    سقف تخفیف {formatDisplayNumber(range.maxDiscountPercent)}٪ · {range.isActive ? 'فعال' : 'غیرفعال'}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <ErpButton label="ویرایش" disabled={saving} onClick={() => handleEdit(range)} icon={FaSave} tone="neutral" variant="outline" />
                  <ErpButton label="حذف" title={'حذف بازهٔ ' + rangeLabel(range)} opensDialog disabled={saving}
                    onClick={() => selectDelete(range)} icon={FaTrash} tone="danger" variant="outline" />
                </div>
              </article>
            ))}
          </div>
        )}
      </ErpSection>
      <ErpSheet open={!!target} presentation="modal" title="حذف بازه" pending={deleting} onClose={closeDelete}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <ErpButton label="انصراف" variant="outline" tone="neutral" onClick={closeDelete} disabled={deleting} />
            <ErpButton label={deleting ? 'در حال حذف…' : 'تأیید حذف'} variant="solid" tone="danger" onClick={confirmDelete} disabled={deleting} />
          </div>
        }>
        {target && (
          <div className="space-y-3 [overflow-wrap:anywhere]">
            <p className="font-bold">{rangeLabel(target)} · سقف {formatDisplayNumber(target.maxDiscountPercent)}٪</p>
            <p>این بازه از قواعد تخفیف حذف می‌شود. تخفیف قراردادهای ثبت‌شده تغییر نمی‌کند.</p>
            {deleteError && <ErpInlineState kind="error" title={deleteError} />}
          </div>
        )}
      </ErpSheet>
    </ErpPage>
  );
}
