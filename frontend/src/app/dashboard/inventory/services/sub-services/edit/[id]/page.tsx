'use client';
import { ErpLoading, ErpInlineState } from '@/components/erp';
import React, { useState, useEffect } from 'react';
import { useRouter, useParams } from 'next/navigation';
import { getOperationalErrorMessage } from '@/lib/operationalError';
import { servicesAPI } from '@/lib/api';
import { InventoryMasterDataForm } from '@/features/inventory/master-data/InventoryMasterDataUi';

const EditSubServicePage: React.FC = () => {
  const router = useRouter();
  const params = useParams();
  const subServiceId = params.id as string;

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [initialLoading, setInitialLoading] = useState(true);
  const [formData, setFormData] = useState({
    code: '',
    name: '',
    namePersian: '',
    description: '',
    minimumQuantity: '',
    pricePerMeter: '',
    calculationBase: 'length' as 'length' | 'squareMeters',
    images: [] as string[],
    isActive: true
  });
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    setLoadError('');
    setInitialLoading(true);
    loadSubService();
  }, [subServiceId, loadAttempt]);

  const loadSubService = async () => {
    try {
      setInitialLoading(true);
      const response = await servicesAPI.getSubService(subServiceId);

      if (response.data.success) {
        const subService = response.data.data;
        setFormData({
          code: subService.code,
          name: subService.name || '',
          namePersian: subService.namePersian,
          description: subService.description || '',
          minimumQuantity: subService.minimumQuantity?.toString() || '',
          pricePerMeter: subService.pricePerMeter.toString(),
          calculationBase: subService.calculationBase || 'length',
          images: subService.images || [],
          isActive: subService.isActive
        });
      } else {
        setLoadError('خطا در دریافت اطلاعات ابزار');
      }
    } catch (error) {
      console.error('Error loading sub-service:', error);
      setLoadError('خطا در دریافت اطلاعات ابزار');
    } finally {
      setInitialLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrors({});

    try {
      const response = await servicesAPI.updateSubService(subServiceId, formData);

      if (response.data.success) {
        // Redirect back to services page
        router.push('/dashboard/inventory/services');
      } else {
        setErrors({ general: 'خطا در ذخیره ابزار' });
      }
    } catch (error: any) {
      console.error('Error updating sub-service:', error);

      if (error.response?.data?.details) {
        const newErrors: Record<string, string> = {};
        error.response.data.details.forEach((detail: any) => {
          newErrors[detail.path] = detail.msg;
        });
        setErrors(newErrors);
      } else {
        setErrors({ general: getOperationalErrorMessage(error, { failedAction: 'ذخیره اطلاعات خدمات', nextStep: 'اطلاعات حفظ شده است؛ مقدار و مجوز خود را بررسی و دوباره تلاش کنید.' }) });
      }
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
    <InventoryMasterDataForm
      title="ویرایش ابزار"
      kind="subService"
      values={formData}
      errors={errors}
      pending={loading}
      submitLabel="ذخیره ابزار"
      onChange={(patch) => setFormData((previous) => ({ ...previous, ...patch }))}
      onSubmit={handleSubmit}
      onCancel={handleCancel}
    />
  );
};

export default EditSubServicePage;
