'use client';
import { ErpBadge, ErpButton, ErpCard, ErpField as SalesAuthoringField, ErpFieldView, ErpInlineState, ErpInput, ErpLoading, ErpAdaptiveSelect, ErpSummaryGrid, ErpTextarea } from '@/components/erp';
import React, { useState, useEffect, useRef } from 'react';
import { useRouter, useParams } from 'next/navigation';
import { Product } from '@/types/product';
import { dashboardAPI, resolveBackendAssetUrl, salesAPI } from '@/lib/api';
import { canEditProducts } from '@/lib/permissions';
import { formatPrice } from '@/lib/numberFormat';
import FormattedNumberInput from '@/components/FormattedNumberInput';
import CatalogImagePicker from '@/components/CatalogImagePicker';
import { SalesAuthoringPage, SalesAuthoringSection, hasSalesDraftChanged } from '@/features/sales/authoring/SalesAuthoringUi';
import { getSalesErrorSummary, getSalesOperationalErrorKind, getSalesOperationalErrorMessage, mapProductEditValidationErrors } from '@/features/sales/salesOperationalError';

// Product name generation utilities
const generateFullProductName = (product: Product): string => {
  const parts = [
    product.stoneTypeNamePersian,
    product.cuttingDimensionNamePersian,
    `عرض ${product.widthValue}×ضخامت ${product.thicknessValue}cm`,
    product.mineNamePersian,
    product.finishNamePersian,
    product.colorNamePersian,
    product.qualityNamePersian
  ].filter(part => part && part.trim() !== '');

  return parts.join(' - ');
};

type ProductEditValues = {
  basePrice: string;
  motherLengthValue: string;
  isAvailable: boolean;
  leadTime: string;
  description: string;
  images: string[];
  preparedSalesUnit: 'count' | 'squareMeter' | 'ton';
  volumetricSalesUnit: 'count' | 'squareMeter' | 'ton';
};

const ProductDetailPage: React.FC = () => {
  const router = useRouter();
  const params = useParams();
  const productId = params.id as string;

  const [product, setProduct] = useState<Product | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [loadErrorKind, setLoadErrorKind] = useState<'error' | 'permission' | 'stale'>('error');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error' | 'permission' | 'stale'; title: string }>();
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [editAccess, setEditAccess] = useState(false);
  const [accessError, setAccessError] = useState(false);
  const [accessAttempt, setAccessAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setAccessError(false);
    dashboardAPI.getProfile().then(response => {
      if (!active) return;
      setEditAccess(response.data.success && canEditProducts(response.data.data));
      setAccessError(!response.data.success);
    }).catch(() => { if (active) { setEditAccess(false); setAccessError(true); } });
    return () => { active = false; };
  }, [accessAttempt]);
  const [editing, setEditing] = useState(false);
  const [savedFormSnapshot, setSavedFormSnapshot] = useState<ProductEditValues | null>(null);
  const productRequestSequenceRef = useRef(0);
  const [formData, setFormData] = useState<ProductEditValues>({
    basePrice: '',
    motherLengthValue: '',
    isAvailable: true,
    leadTime: '',
    description: '',
    images: [] as string[],
    preparedSalesUnit: 'count',
    volumetricSalesUnit: 'ton',
  });

  useEffect(() => {
    if (productId) {
      fetchProduct();
    }
  }, [productId]);

  const fetchProduct = async () => {
    const requestSequence = ++productRequestSequenceRef.current;
    try {
      setLoading(true);
      const response = await salesAPI.getProduct(productId);
      if (requestSequence !== productRequestSequenceRef.current) return;

      if (response.data.success && response.data.data) {
        const data = response.data;
        setProduct(data.data);
        const nextFormData = {
          basePrice: data.data.basePrice?.toString() || '',
          motherLengthValue: data.data.motherLengthValue?.toString() || '',
          isAvailable: data.data.isAvailable,
          leadTime: data.data.leadTime?.toString() || '',
          description: data.data.description || '',
          images: data.data.images || [],
          preparedSalesUnit: data.data.preparedSalesUnit || 'count',
          volumetricSalesUnit: data.data.volumetricSalesUnit || 'ton',
        };
        setFormData(nextFormData);
        setSavedFormSnapshot(nextFormData);
        setLoadError('');
        setLoadErrorKind('error');
      } else if (response.data.success) {
        setProduct(null);
        setSavedFormSnapshot(null);
        setLoadError('');
        setLoadErrorKind('error');
      } else {
        const failure = { response };
        setLoadErrorKind(getSalesOperationalErrorKind(failure));
        setLoadError(getSalesOperationalErrorMessage(failure, {
          failedAction: 'دریافت اطلاعات محصول',
          nextStep: 'به فهرست محصولات برگردید یا دوباره تلاش کنید.'
        }));
      }
    } catch (error) {
      if (requestSequence !== productRequestSequenceRef.current) return;
      console.error('Error fetching product:', error);
      setLoadErrorKind(getSalesOperationalErrorKind(error));
      setLoadError(getSalesOperationalErrorMessage(error, {
        failedAction: 'دریافت اطلاعات محصول',
        nextStep: 'به فهرست محصولات برگردید یا دوباره تلاش کنید.'
      }));
    } finally {
      if (requestSequence === productRequestSequenceRef.current) setLoading(false);
    }
  };

  const handleSave = async () => {
    if (!editAccess || saving) return;
    try {
      setSaving(true);
      const response = await salesAPI.updateProduct(productId, {
        basePrice: formData.basePrice ? parseFloat(formData.basePrice) : null,
        motherLengthValue: formData.motherLengthValue
          ? parseFloat(formData.motherLengthValue)
          : null,
        isAvailable: formData.isAvailable,
        leadTime: formData.leadTime ? parseInt(formData.leadTime) : null,
        description: formData.description || null,
        images: formData.images,
        preparedSalesUnit: formData.preparedSalesUnit,
        volumetricSalesUnit: formData.volumetricSalesUnit,
      });

      if (response.data.success) {
        setProduct(response.data.data);
        setSavedFormSnapshot(formData);
        setEditing(false);
        setFieldErrors({});
        setFeedback({ kind: 'success', title: 'محصول با موفقیت به‌روزرسانی شد.' });
      } else {
        const mapped = mapProductEditValidationErrors(response.data?.details || []);
        setFieldErrors(mapped);
        const failure = { response };
        setFeedback({
          kind: getSalesOperationalErrorKind(failure),
          title: getSalesOperationalErrorMessage(failure, {
            failedAction: 'به‌روزرسانی محصول',
            nextStep: 'مقادیر مشخص‌شده را بررسی کنید و دوباره ذخیره کنید.',
            preserveInput: true,
            uncertainMutation: true
          })
        });
      }
    } catch (error) {
      console.error('Error updating product:', error);
      const mapped = mapProductEditValidationErrors((error as any)?.response?.data?.details || []);
      setFieldErrors(mapped);
      setFeedback({
        kind: getSalesOperationalErrorKind(error),
        title: getSalesOperationalErrorMessage(error, {
          failedAction: 'به‌روزرسانی محصول',
          nextStep: 'مقادیر مشخص‌شده را بررسی کنید و دوباره ذخیره کنید.',
          preserveInput: true,
          uncertainMutation: true
        })
      });
    } finally {
      setSaving(false);
    }
  };

  if (loading && !product) return <ErpLoading />;

  if (loadError && !product) {
    return (
      <SalesAuthoringPage appearance="glass" title="جزئیات محصول" backHref="/dashboard/sales/products">
        <ErpInlineState kind={loadErrorKind} title={loadError} action={{ label: 'تلاش دوباره', onClick: fetchProduct }} />
      </SalesAuthoringPage>
    );
  }

  if (!product) {
    return (
      <SalesAuthoringPage appearance="glass" title="جزئیات محصول" backHref="/dashboard/sales/products">
        <ErpInlineState kind="empty" title="محصول یافت نشد" action={{ label: 'بازگشت به لیست محصولات', href: '/dashboard/sales/products' }} />
      </SalesAuthoringPage>
    );
  }

  const cancelEditing = () => {
    if (savedFormSnapshot) setFormData(savedFormSnapshot);
    setEditing(false);
    setFieldErrors({});
    setFeedback(undefined);
  };

  return (
    <SalesAuthoringPage
      appearance="glass"
      title={product.namePersian || generateFullProductName(product)}
      description={product.namePersian !== generateFullProductName(product) ? generateFullProductName(product) : undefined}
      actions={editAccess ? [{
        label: editing ? 'لغو ویرایش' : 'ویرایش', onClick: editing ? cancelEditing : () => setEditing(true),
        tone: editing ? 'neutral' : 'primary', variant: editing ? 'outline' : 'glass', disabled: saving,
      }] : []}
      headerDetails={<ErpSummaryGrid columns={3} items={[
        { label: 'قیمت پایه', value: product.basePrice == null
          ? 'قیمت تعیین نشده' : formatPrice(product.basePrice, product.currency) },
        { label: 'موجودی', value: <ErpBadge tone={product.isAvailable ? 'success' : 'danger'}>{product.isAvailable ? 'موجود' : 'ناموجود'}</ErpBadge> },
        { label: 'وضعیت کاتالوگ', value: <ErpBadge tone={product.isActive ? 'success' : 'neutral'}>{product.isActive ? 'فعال' : 'غیرفعال'}</ErpBadge> },
      ]} />}
      backHref="/dashboard/sales/products"
      feedback={getSalesErrorSummary(fieldErrors)
        ? { kind: 'error', title: getSalesErrorSummary(fieldErrors) }
        : feedback ?? (editing && savedFormSnapshot && hasSalesDraftChanged(formData, savedFormSnapshot) ? { kind: 'stale', title: 'تغییرات این فرم تا زمان ذخیره نهایی نشده‌اند.' } : undefined)}
    >
      {accessError && <ErpInlineState kind="error" title="دریافت دسترسی ویرایش محصول ممکن نشد" action={{ label: 'تلاش مجدد', onClick: () => setAccessAttempt(n => n + 1) }} />}
      {loadError && (
        <ErpInlineState
          kind="stale"
          title={`آخرین اطلاعات موفق محصول نمایش داده می‌شود. ${loadError}`}
          action={{ label: 'دریافت دوباره', onClick: fetchProduct }}
        />
      )}
      <SalesAuthoringSection title="مشخصات محصول">
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          {/* Product Information */}
          <ErpCard className="min-w-0 p-5 lg:col-span-2">
            <div className="min-w-0 space-y-5">
              <div className="grid gap-3 md:grid-cols-2">
                {/* Product Name English */}
                <ErpFieldView label="نام انگلیسی" value={<>{product.name}</>} />

                {/* Stone Type */}
                <ErpFieldView label="نوع سنگ" value={<>{product.stoneTypeNamePersian}</>} />

                {/* Dimensions */}
                <ErpFieldView label="ابعاد" value={<>{product.widthValue} × {product.thicknessValue} سانتی‌متر</>} />

                {/* Mine */}
                {editing ? (
                  <SalesAuthoringField label="طول مادر" error={fieldErrors.motherLengthValue}>
                    <ErpInput
                      value={formData.motherLengthValue}
                      onChange={(event) => setFormData({
                        ...formData,
                        motherLengthValue: event.target.value
                      })}
                      inputMode="decimal"
                    />
                  </SalesAuthoringField>
                ) : <ErpFieldView label="طول مادر" value={product.motherLengthValue ? `${product.motherLengthValue} متر` : 'در موجودی ثبت نشده است'} />}

                {/* Mine */}
                <ErpFieldView label="معدن" value={<>{product.mineNamePersian}</>} />

                {/* Finish */}
                <ErpFieldView label="نوع پرداخت" value={<>{product.finishNamePersian}</>} />

                {/* Color */}
                <ErpFieldView label="رنگ" value={<>{product.colorNamePersian}</>} />

                {/* Quality */}
                <ErpFieldView label="کیفیت" value={<>{product.qualityNamePersian}</>} />

                {/* Cutting Dimension */}
                <ErpFieldView label="ابعاد برش" value={<>{product.cuttingDimensionNamePersian}</>} />
              </div>
            </div>
          </ErpCard>

          {/* Pricing and Management */}
          <div className="min-w-0 space-y-5">
            {/* Pricing */}
            <ErpCard className="p-5">
              <h3 className="text-lg font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)] mb-4">
                قیمت‌گذاری
              </h3>

              <div className="space-y-4">
                {/* Base Price */}
                {editing ? (
                  <SalesAuthoringField label="قیمت پایه (ریال)" error={fieldErrors.basePrice}>
                    <FormattedNumberInput
                      value={formData.basePrice ? parseFloat(formData.basePrice) : 0}
                      onChange={(value) => setFormData({ ...formData, basePrice: value.toString() })}
                      placeholder="قیمت را وارد کنید"
                      min={0}
                    />
                  </SalesAuthoringField>
                ) : null}

                {/* Currency */}
                <ErpFieldView label="واحد پول" value={<>{product.currency}</>} />

                {editing ? <>
                  <SalesAuthoringField label="واحد فروش محصول آماده">
                    <ErpAdaptiveSelect label="واحد فروش محصول آماده" value={formData.preparedSalesUnit} onValueChange={value => setFormData({ ...formData,
                      preparedSalesUnit: value as ProductEditValues['preparedSalesUnit'] })}>
                      <option value="count">عدد</option><option value="squareMeter">مترمربع</option><option value="ton">تن</option>
                    </ErpAdaptiveSelect>
                  </SalesAuthoringField>
                  <SalesAuthoringField label="واحد فروش محصول حجمی">
                    <ErpAdaptiveSelect label="واحد فروش محصول حجمی" value={formData.volumetricSalesUnit} onValueChange={value => setFormData({ ...formData,
                      volumetricSalesUnit: value as ProductEditValues['volumetricSalesUnit'] })}>
                      <option value="count">عدد</option><option value="squareMeter">مترمربع</option><option value="ton">تن</option>
                    </ErpAdaptiveSelect>
                  </SalesAuthoringField>
                </> : <>
                  <ErpFieldView label="واحد فروش محصول آماده" value={{ count: 'عدد', squareMeter: 'مترمربع', ton: 'تن' }[product.preparedSalesUnit || 'count']} />
                  <ErpFieldView label="واحد فروش محصول حجمی" value={{ count: 'عدد', squareMeter: 'مترمربع', ton: 'تن' }[product.volumetricSalesUnit || 'ton']} />
                </>}

                {/* Lead Time */}
                {editing ? (
                  <SalesAuthoringField label="زمان تحویل (روز)" error={fieldErrors.leadTime}>
                    <FormattedNumberInput
                      value={formData.leadTime ? parseFloat(formData.leadTime) : 0}
                      onChange={(value) => setFormData({ ...formData, leadTime: value.toString() })}
                      placeholder="تعداد روز"
                      min={0}
                    />
                  </SalesAuthoringField>
                ) : <ErpFieldView label="زمان تحویل (روز)" value={product.leadTime ? `${product.leadTime} روز` : 'تعیین نشده'} />}
              </div>
            </ErpCard>

            {editing && <ErpCard className="p-5">
              <h3 className="text-lg font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)] mb-4">
                وضعیت
              </h3>

              <div className="space-y-4">
                {/* Availability */}
                <SalesAuthoringField label="وضعیت موجودی" error={fieldErrors.isAvailable}>
                    <ErpAdaptiveSelect
                      label="وضعیت موجودی"
                      value={formData.isAvailable.toString()}
                      onValueChange={value => setFormData({ ...formData, isAvailable: value === 'true' })}
                    >
                      <option value="true">موجود</option>
                      <option value="false">ناموجود</option>
                    </ErpAdaptiveSelect>
                  </SalesAuthoringField>
              </div>
            </ErpCard>}

            {/* Description */}
            <ErpCard className="p-5">
              {editing ? (
                <SalesAuthoringField label="توضیحات" error={fieldErrors.description}>
                <ErpTextarea
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  rows={4}
                  placeholder="توضیحات محصول را وارد کنید"
                />
                </SalesAuthoringField>
              ) : <ErpFieldView label="توضیحات" value={product.description || 'توضیحی وارد نشده است'} />}
            </ErpCard>

            <ErpCard className="p-5">
              {editing ? (
                <div className="space-y-2">
                  <CatalogImagePicker
                    images={formData.images}
                    onChange={(images) => setFormData({ ...formData, images })}
                    error={fieldErrors.images}
                  />
                </div>
              ) : (
                <>
                  <h3 className="text-lg font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)] mb-4">تصاویر</h3>
                  {product.images && product.images.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      {product.images.slice(0, 3).map((image, index) => (
                        <img key={`${image}-${index}`} src={resolveBackendAssetUrl(image)} alt={product.namePersian} className="h-16 w-16 rounded-lg object-cover" />
                      ))}
                    </div>
                  ) : (
                    <div className="px-4 py-2 bg-[var(--sds-surface-subtle)] dark:bg-[var(--sds-surface-raised)] rounded-lg">تصویری ثبت نشده است</div>
                  )}
                </>
              )}
            </ErpCard>

            {/* Save Button */}
            {editing && (
              <div className="flex flex-col gap-3 sm:flex-row">
                <ErpButton label={saving ? 'در حال ذخیره…' : 'ذخیره تغییرات'} onClick={handleSave}
                  disabled={saving} tone="primary" variant="solid" />
                <ErpButton label="لغو" onClick={cancelEditing} disabled={saving} variant="ghost" />
              </div>
            )}
          </div>
        </div>
      </SalesAuthoringSection>
    </SalesAuthoringPage>
  );
};

export default ProductDetailPage;
