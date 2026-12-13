'use client';
import { ErpButton, ErpSheet, ErpLoading, ErpInlineState } from '@/components/erp';
import React, { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { getOperationalErrorMessage } from '@/lib/operationalError';
import { servicesAPI } from '@/lib/api';
import { InventoryMasterDataForm } from '@/features/inventory/master-data/InventoryMasterDataUi';

const EditStoneFinishingPage: React.FC = () => {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const finishingId = params?.id;

  const [loading, setLoading] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [initialLoading, setInitialLoading] = useState(true);
  const [formData, setFormData] = useState({
    code: '',
    namePersian: '',
    name: '',
    description: '',
    minimumQuantity: '',
    pricePerSquareMeter: '',
    calculationBase: 'squareMeters' as 'length' | 'squareMeters',
    images: [] as string[],
    isActive: true
  });
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    setLoadError('');
    setInitialLoading(true);
    const loadFinishing = async () => {
      if (!finishingId) return;
      try {
        const response = await servicesAPI.getStoneFinishing(finishingId);
        if (response.data.success) {
          const data = response.data.data;
          setFormData({
            code: data.code || '',
            namePersian: data.namePersian || '',
            name: data.name || '',
            description: data.description || '',
            minimumQuantity: data.minimumQuantity?.toString() || '',
            pricePerSquareMeter: (data.unitPrice ?? data.pricePerSquareMeter)?.toString() || '',
            calculationBase: data.calculationBase === 'length' ? 'length' : 'squareMeters',
            images: data.images || [],
            isActive: data.isActive
          });
        } else {
          setLoadError('فرآوری سنگ یافت نشد');
        }
      } catch (error) {
        console.error('Error loading stone finishing:', error);
        setLoadError('فرآوری سنگ یافت نشد');
      } finally {
        setInitialLoading(false);
      }
    };

    loadFinishing();
  }, [finishingId, loadAttempt]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!finishingId) return;
    setLoading(true);
    setErrors({});

    if (!formData.code.trim()) {
      setErrors({ code: 'کد فرآوری سنگ الزامی است' });
      setLoading(false);
      return;
    }

    try {
      const response = await servicesAPI.updateStoneFinishing(finishingId, {
        ...formData,
        unitPrice: parseFloat(formData.pricePerSquareMeter || '0'),
        pricePerSquareMeter: parseFloat(formData.pricePerSquareMeter || '0')
      });

      if (response.data.success) {
        router.push('/dashboard/inventory/services');
      } else {
        setErrors({ general: 'فرآوری سنگ یافت نشد' });
      }
    } catch (error: any) {
      console.error('Error updating stone finishing:', error);
      if (error.response?.data?.details) {
        const newErrors: Record<string, string> = {};
        error.response.data.details.forEach((detail: any) => {
          const key = Array.isArray(detail.path) ? detail.path.join('.') : detail.path;
          newErrors[key] = detail.msg;
        });
        setErrors(newErrors);
      } else {
        setErrors({ general: getOperationalErrorMessage(error, { failedAction: 'ذخیره اطلاعات خدمات', nextStep: 'اطلاعات حفظ شده است؛ مقدار و مجوز خود را بررسی و دوباره تلاش کنید.' }) });
      }
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async () => {
    if (!finishingId) return;
    if (loading) return;
    setLoading(true);
    try {
      await servicesAPI.deleteStoneFinishing(finishingId);
      router.push('/dashboard/inventory/services');
    } catch (error) {
      setErrors({ general: getOperationalErrorMessage(error, { failedAction: 'حذف فرآوری سنگ', nextStep: 'وضعیت قلم و مجوز حذف را بررسی کنید.' }) });
      setConfirmDelete(false);
    } finally {
      setLoading(false);
    }
  };

  const handleCancel = () => {
    router.push('/dashboard/inventory/services');
  };

  if (initialLoading) return <ErpLoading />;
  if (loadError) return <ErpInlineState kind="error" title={loadError} actions={[
    { label: 'تلاش مجدد', onClick: () => setLoadAttempt(n => n + 1) },
    { label: 'بازگشت به خدمات', href: '/dashboard/inventory/services' },
  ]} />;

  return (
    <>
    <InventoryMasterDataForm
        title="ویرایش فرآوری سنگ"
        kind="stoneFinishing"
        values={formData}
        errors={errors}
        pending={loading}
        submitLabel="ذخیره فرآوری سنگ"
        onChange={(patch) => setFormData((previous) => ({ ...previous, ...patch }))}
        onSubmit={handleSubmit}
        onCancel={handleCancel}
        deleteAction={{ label: 'حذف فرآوری سنگ', onClick: () => setConfirmDelete(true) }}
      />
      <ErpSheet open={confirmDelete} title="تأیید حذف فرآوری سنگ" presentation="modal" pending={loading} onClose={() => setConfirmDelete(false)}
        footer={<div className="flex gap-3"><ErpButton label="حذف" tone="danger" disabled={loading} onClick={handleDelete} /><ErpButton label="انصراف" variant="outline" disabled={loading} onClick={() => setConfirmDelete(false)} /></div>}>
        آیا از حذف «{formData.namePersian}» مطمئن هستید؟
      </ErpSheet>
    </>
  );
};

export default EditStoneFinishingPage;
