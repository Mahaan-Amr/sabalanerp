'use client';
import { ErpInput, ErpAdaptiveSelect, ErpTextarea, ErpSheet, ErpField } from '@/components/erp';
import React, { useEffect, useState } from 'react';
import { FaBoxes, FaCog, FaEdit, FaPlus, FaToggleOff, FaToggleOn, FaTrash, FaWarehouse } from 'react-icons/fa';
import { ErpBadge, ErpButton, ErpEmptyState, ErpListPage, ErpLoading, ErpInlineState, ErpSegmentedControl } from '@/components/erp';
import { dashboardAPI, inventoryAPI } from '@/lib/api';
import { useSearchParams } from 'next/navigation';
import { formatInventoryMeasurement, inventoryMeasurementUnits } from '@/features/inventory/master-data/measurement';

interface MasterDataItem {
  id: string;
  code: string;
  name?: string;
  namePersian: string;
  description?: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  value?: number | string;
  unit?: string;
}

type FieldConfig = {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'select' | 'number';
  required?: boolean;
  options?: Array<string | { value: boolean | string; label: string }>;
};

type MasterDataSection = {
  id: string;
  title: string;
  titlePersian: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  apiMethod: (params?: any) => Promise<any>;
  createMethod: (data: any) => Promise<any>;
  updateMethod: (id: string, data: any) => Promise<any>;
  deleteMethod: (id: string) => Promise<any>;
  canView: boolean;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  fields: FieldConfig[];
};

const baseFields: FieldConfig[] = [
  { key: 'code', label: 'کد', type: 'text', required: true },
  { key: 'namePersian', label: 'نام فارسی', type: 'text', required: true },
  { key: 'name', label: 'نام انگلیسی', type: 'text' },
  { key: 'description', label: 'توضیحات', type: 'textarea' },
  {
    key: 'isActive',
    label: 'وضعیت',
    type: 'select',
    options: [
      { value: true, label: 'فعال' },
      { value: false, label: 'غیرفعال' },
    ],
  },
];

const measurableFields: FieldConfig[] = [
  { key: 'code', label: 'کد', type: 'text', required: true },
  { key: 'namePersian', label: 'نام فارسی', type: 'text', required: true },
  { key: 'name', label: 'نام انگلیسی', type: 'text' },
  { key: 'value', label: 'مقدار', type: 'number', required: true },
  { key: 'unit', label: 'واحد', type: 'select', required: true, options: Object.entries(inventoryMeasurementUnits).map(([value, label]) => ({ value, label })) },
  { key: 'description', label: 'توضیحات', type: 'textarea' },
];

const createSections = (): MasterDataSection[] => [
  { id: 'cut-types', title: 'Cut Types', titlePersian: 'نوع برش', description: 'مدیریت انواع برش سنگ', icon: FaCog, apiMethod: inventoryAPI.getCutTypes, createMethod: inventoryAPI.createCutType, updateMethod: inventoryAPI.updateCutType, deleteMethod: inventoryAPI.deleteCutType, canView: false, canCreate: false, canEdit: false, canDelete: false, fields: baseFields },
  { id: 'stone-materials', title: 'Stone Materials', titlePersian: 'جنس سنگ', description: 'مدیریت جنس و متریال سنگ', icon: FaBoxes, apiMethod: inventoryAPI.getStoneMaterials, createMethod: inventoryAPI.createStoneMaterial, updateMethod: inventoryAPI.updateStoneMaterial, deleteMethod: inventoryAPI.deleteStoneMaterial, canView: false, canCreate: false, canEdit: false, canDelete: false, fields: baseFields },
  { id: 'cut-widths', title: 'Cut Widths', titlePersian: 'عرض برش', description: 'مدیریت عرض های قابل استفاده در برش', icon: FaCog, apiMethod: inventoryAPI.getCutWidths, createMethod: inventoryAPI.createCutWidth, updateMethod: inventoryAPI.updateCutWidth, deleteMethod: inventoryAPI.deleteCutWidth, canView: false, canCreate: false, canEdit: false, canDelete: false, fields: measurableFields },
  { id: 'thicknesses', title: 'Thicknesses', titlePersian: 'ضخامت', description: 'مدیریت ضخامت های سنگ', icon: FaCog, apiMethod: inventoryAPI.getThicknesses, createMethod: inventoryAPI.createThickness, updateMethod: inventoryAPI.updateThickness, deleteMethod: inventoryAPI.deleteThickness, canView: false, canCreate: false, canEdit: false, canDelete: false, fields: measurableFields },
  { id: 'mines', title: 'Mines', titlePersian: 'معادن', description: 'مدیریت معادن و منابع سنگ', icon: FaWarehouse, apiMethod: inventoryAPI.getMines, createMethod: inventoryAPI.createMine, updateMethod: inventoryAPI.updateMine, deleteMethod: inventoryAPI.deleteMine, canView: false, canCreate: false, canEdit: false, canDelete: false, fields: baseFields },
  { id: 'finish-types', title: 'Finish Types', titlePersian: 'نوع فرآوری', description: 'مدیریت انواع فرآوری و پرداخت سنگ', icon: FaCog, apiMethod: inventoryAPI.getFinishTypes, createMethod: inventoryAPI.createFinishType, updateMethod: inventoryAPI.updateFinishType, deleteMethod: inventoryAPI.deleteFinishType, canView: false, canCreate: false, canEdit: false, canDelete: false, fields: baseFields },
  { id: 'colors', title: 'Colors', titlePersian: 'رنگ/طرح', description: 'مدیریت رنگ ها و طرح های سنگ', icon: FaCog, apiMethod: inventoryAPI.getColors, createMethod: inventoryAPI.createColor, updateMethod: inventoryAPI.updateColor, deleteMethod: inventoryAPI.deleteColor, canView: false, canCreate: false, canEdit: false, canDelete: false, fields: baseFields },
];


const sectionActionKey: Record<string, string> = {
  'cut-types': 'CUT_TYPES',
  'stone-materials': 'STONE_MATERIALS',
  'cut-widths': 'CUT_WIDTHS',
  thicknesses: 'THICKNESSES',
  mines: 'MINES',
  'finish-types': 'FINISH_TYPES',
  colors: 'COLORS',
};

const MasterDataManagement: React.FC = () => {
  const [deleteItem, setDeleteItem] = useState<MasterDataItem | null>(null);
  const query = useSearchParams();
  const requested = query.get('section');
  const [availabilityAttempt, setAvailabilityAttempt] = useState(0);
  const [availabilityError, setAvailabilityError] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [data, setData] = useState<MasterDataItem[]>([]);
  const [dataLoading, setDataLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingItem, setEditingItem] = useState<MasterDataItem | null>(null);
  const [formData, setFormData] = useState<Record<string, any>>({});
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; title: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [masterDataSections, setMasterDataSections] = useState<MasterDataSection[]>(createSections);

  const activeSection = requested && masterDataSections.some(section => section.id === requested) ? requested : 'cut-types';
  useEffect(() => {
    let active = true;
    setInitialLoading(true);
    setAvailabilityError(false);
    const loadActionAvailability = async () => {
      try {
        const response = await dashboardAPI.getActionAvailability('inventory');
        if (!active) return;
        if (response.data.success) {
          const actions = response.data.data || {};
          setMasterDataSections((prevSections) =>
            prevSections.map((section) => {
              const actionKey = sectionActionKey[section.id];
              return {
                ...section,
                canView: actions[`VIEW_${actionKey}`]?.enabled === true,
                canCreate: actions[`CREATE_${actionKey}`]?.enabled === true,
                canEdit: actions[`EDIT_${actionKey}`]?.enabled === true,
                canDelete: actions[`DELETE_${actionKey}`]?.enabled === true,
              };
            })
          );
        } else setAvailabilityError(true);
      } catch {
        if (active) setAvailabilityError(true);
      } finally {
        if (active) setInitialLoading(false);
      }
    };

    void loadActionAvailability();
    return () => { active = false; };
  }, [availabilityAttempt]);

  const currentSection = masterDataSections.find(section => section.id === activeSection);
  useEffect(() => {
    let active = true;
    setData([]);
    setLoadError(false);
    if (!currentSection?.canView) { setDataLoading(false); return; }
    setDataLoading(true);
    currentSection.apiMethod({ search: '' }).then(response => {
      if (!active) return;
      if (response.data.success) setData(response.data.data || []);
      else setLoadError(true);
    }).catch(() => { if (active) setLoadError(true); })
      .finally(() => { if (active) setDataLoading(false); });
    return () => { active = false; };
  }, [currentSection, revision]);

  const handleSectionChange = (sectionId: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set('section', sectionId);
    window.history.replaceState(null, '', url);
    setFeedback(null);
    setSearchTerm('');
  };

  const handleCreate = () => {
    setEditingItem(null);
    setFormData({});
    setFormErrors({});
    setFeedback(null);
    setShowCreateModal(true);
  };

  const handleEdit = (item: MasterDataItem) => {
    setEditingItem(item);
    setFormData({
      code: item.code,
      namePersian: item.namePersian,
      name: item.name || '',
      description: item.description || '',
      isActive: item.isActive,
      ...(item.value && { value: item.value }),
      ...(item.unit && { unit: item.unit }),
    });
    setFormErrors({});
    setFeedback(null);
    setShowCreateModal(true);
  };

  const handleDelete = async (item: MasterDataItem) => {
    const section = masterDataSections.find((item) => item.id === activeSection);
    if (!section || !section.canDelete) return;

    setLoading(true);
    try {
      await section.deleteMethod(item.id);
      setFeedback({ kind: 'success', title: `وضعیت ${item.namePersian} با موفقیت تغییر کرد.` });
      setRevision(n => n + 1);
    } catch (error: any) {
      console.error('Error deleting item:', error);
      setFeedback({ kind: 'error', title: error.response?.data?.error || 'لطفا دوباره تلاش کنید.' });
    } finally {
      setLoading(false);
    }
  };

  const handleToggleStatus = async (item: MasterDataItem) => {
    const section = masterDataSections.find((item) => item.id === activeSection);
    if (!section || !section.canEdit) return;

    setLoading(true);
    try {
      await section.updateMethod(item.id, { isActive: !item.isActive });
      setFeedback({ kind: 'success', title: `وضعیت ${item.namePersian} با موفقیت تغییر کرد.` });
      setRevision(n => n + 1);
    } catch (error: any) {
      console.error('Error toggling status:', error);
      setFeedback({ kind: 'error', title: error.response?.data?.error || 'لطفا دوباره تلاش کنید.' });
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async () => {
    if (loading || !currentSection || !(editingItem ? currentSection.canEdit : currentSection.canCreate)) return;
    const errors: Record<string, string> = {};
    currentSection?.fields.forEach((field) => {
      if (field.required && !formData[field.key]) {
        errors[field.key] = `${field.label} الزامی است`;
      }
    });

    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      return;
    }

    setLoading(true);
    try {
      if (editingItem) {
        await currentSection?.updateMethod(editingItem.id, formData);
        setFeedback({ kind: 'success', title: `${editingItem.namePersian} با موفقیت به روزرسانی شد.` });
      } else {
        await currentSection?.createMethod(formData);
        setFeedback({ kind: 'success', title: 'مورد جدید با موفقیت ایجاد شد.' });
      }

      setRevision(n => n + 1);
      setShowCreateModal(false);
      setFormData({});
      setFormErrors({});
      setEditingItem(null);
    } catch (error: any) {
      console.error('Error saving item:', error);
      setFeedback({ kind: 'error', title: error.response?.data?.error || 'لطفا دوباره تلاش کنید.' });
    } finally {
      setLoading(false);
    }
  };

  const filteredData = data.filter((item) => {
    const query = searchTerm.toLowerCase();
    return item.namePersian.toLowerCase().includes(query) || item.code.toLowerCase().includes(query) || (item.name && item.name.toLowerCase().includes(query));
  });

  if (initialLoading) {
    return <ErpLoading />;
  }

  if (availabilityError) return <ErpInlineState kind="error" title="دریافت دسترسی‌های داده‌های پایه ممکن نشد" action={{ label: 'تلاش مجدد', onClick: () => setAvailabilityAttempt(n => n + 1) }} />;
  return (
    <>
      <ErpListPage
        eyebrow="انبار"
        title="داده‌های پایه"
        backHref="/dashboard/inventory"
        actions={currentSection?.canCreate ? [{ label: 'ایجاد مورد جدید', onClick: handleCreate, opensDialog: true, icon: FaPlus, tone: 'primary', variant: 'solid' }] : []}
        filters={[
          { id: 'search', label: 'جستجو', type: 'search', value: searchTerm, placeholder: 'جستجو بر اساس کد، نام فارسی یا نام انگلیسی...', onChange: setSearchTerm },
        ]}
        sectionNavigation={<ErpSegmentedControl appearance="toolbar" mobileDensity="compact"
          value={activeSection}
          onChange={handleSectionChange}
          options={masterDataSections.map((section) => ({
            label: section.titlePersian,
            value: section.id,
          }))}
        />}
        rows={currentSection?.canView ? filteredData : []}
        rowKey={(item) => item.id}
        rowActionMode="menu" appearance="glass" density="compact" filterLayout="compact" showFilterLabels
        isLoading={currentSection?.canView && dataLoading}
        columns={[
          {
            id: 'name',
            header: 'عنوان',
            priority: 'primary',
            mobilePlacement: 'header',
            cell: (item) => (
              <div>
                <p className="font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">{item.namePersian}</p>
                <p className="mt-1 font-mono text-xs text-[var(--sds-text-secondary)] dark:text-[var(--sds-text-muted)]"><bdi dir="ltr">{item.code}</bdi></p>
              </div>
            ),
          },
          { id: 'englishName', header: 'نام انگلیسی', mobileLabel: 'نام انگلیسی', cell: (item) => item.name || '-' },
          {
            id: 'measure',
            header: 'مقدار',
            mobileLabel: 'مقدار',
            cell: (item) => item.value == null ? '-' : (
              <bdi>{formatInventoryMeasurement(item.value, item.unit)}</bdi>
            ),
          },
          {
            id: 'status', mobilePlacement: 'header',
            header: 'وضعیت',
            mobileLabel: 'وضعیت',
            cell: (item) => <ErpBadge tone={item.isActive ? 'success' : 'neutral'}>{item.isActive ? 'فعال' : 'غیرفعال'}</ErpBadge>,
          },
        ]}
        rowActions={(item) => [
          ...(currentSection?.canEdit ? [{ label: 'ویرایش', onClick: () => handleEdit(item), opensDialog: true, icon: FaEdit, tone: 'info' as const }] : []),
          ...(currentSection?.canEdit ? [{ label: item.isActive ? 'غیرفعال کردن' : 'فعال کردن', onClick: () => handleToggleStatus(item), icon: item.isActive ? FaToggleOn : FaToggleOff, disabled: loading, tone: 'neutral' as const }] : []),
          ...(currentSection?.canDelete ? [{ label: 'حذف', onClick: () => setDeleteItem(item), icon: FaTrash, tone: 'danger' as const }] : []),
        ]}
        emptyState={
          loadError ? <ErpInlineState kind="error" title="دریافت داده‌های پایه ممکن نشد" action={{ label: 'تلاش مجدد', onClick: () => setRevision(n => n + 1) }} /> : currentSection?.canView ? (
            <ErpEmptyState
              title={searchTerm ? 'موردی مطابق جستجو پیدا نشد' : 'هنوز موردی ثبت نشده است'}
              description={searchTerm ? 'عبارت جستجو را تغییر دهید.' : 'برای شروع، یک مورد جدید ایجاد کنید.'}
              icon={FaBoxes}
              action={currentSection?.canCreate && !searchTerm ? { label: 'ایجاد مورد جدید', onClick: handleCreate, opensDialog: true, icon: FaPlus, tone: 'primary', variant: 'solid' } : undefined}
            />
          ) : (
            <ErpEmptyState title="دسترسی به این بخش ندارید" description="برای مشاهده یا مدیریت این اطلاعات با مدیر سیستم تماس بگیرید." icon={FaWarehouse} />
          )
        }
      >
        {!showCreateModal && feedback && <ErpInlineState {...feedback} />}
      </ErpListPage>

      {currentSection && <ErpSheet open={showCreateModal} onClose={() => { setShowCreateModal(false); setFormData({}); setFormErrors({}); setEditingItem(null); }} presentation="modal" size="wide" appearance="form" pending={loading}
        title={`${editingItem ? 'ویرایش' : 'افزودن'} ${currentSection.titlePersian}`}
        footer={<div className="flex flex-wrap justify-end gap-3"><ErpButton label="انصراف" tone="neutral" variant="outline" disabled={loading} onClick={() => { setShowCreateModal(false); setEditingItem(null); setFormData({}); setFormErrors({}); }} /><ErpButton label={loading ? 'در حال ذخیره…' : editingItem ? 'ذخیره تغییرات' : 'ثبت'} onClick={handleSave} disabled={loading} /></div>}
      >
        {feedback && <ErpInlineState {...feedback} />}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {currentSection.fields.map((field) => <ErpField key={field.key} label={field.label} required={field.required} error={formErrors[field.key]} className={field.type === 'textarea' ? 'sm:col-span-2' : undefined}>
            {field.type === 'textarea' ? <ErpTextarea id={field.key} value={formData[field.key] || ''} onChange={event => setFormData({ ...formData, [field.key]: event.target.value })} rows={3} />
            : field.type === 'select' ? <ErpAdaptiveSelect label={field.label} id={field.key} value={formData[field.key] !== undefined ? String(formData[field.key]) : ''} onValueChange={value => setFormData({ ...formData, [field.key]: field.key === 'isActive' ? value === 'true' : value })}>
              <option value="">انتخاب کنید</option>{field.options?.map(option => <option key={typeof option === 'string' ? option : String(option.value)} value={typeof option === 'string' ? option : String(option.value)}>{typeof option === 'string' ? option : option.label}</option>)}
            </ErpAdaptiveSelect> : <ErpInput id={field.key} type={field.type} value={formData[field.key] || ''} onChange={event => setFormData({ ...formData, [field.key]: event.target.value })} />}
          </ErpField>)}
        </div>
      </ErpSheet>}
      <ErpSheet open={Boolean(deleteItem)} onClose={() => setDeleteItem(null)} presentation="modal" title="غیرفعال‌سازی داده پایه" pending={loading}
        footer={<div className="flex flex-wrap gap-3"><ErpButton label="تأیید غیرفعال‌سازی" tone="danger" disabled={loading} onClick={async () => { if (deleteItem) { await handleDelete(deleteItem); setDeleteItem(null); } }} /><ErpButton label="انصراف" variant="outline" disabled={loading} onClick={() => setDeleteItem(null)} /></div>}
      ><p>«{deleteItem?.namePersian}» غیرفعال می‌شود؛ سوابق مرتبط حفظ خواهند شد.</p></ErpSheet>

    </>
  );
};

export default MasterDataManagement;
