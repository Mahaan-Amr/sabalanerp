'use client';
import { useEffect, useMemo, useState } from 'react';
import { FaBuilding, FaCheck, FaDownload, FaEdit, FaEye, FaPlus, FaTimes, FaTrash, FaUsers } from 'react-icons/fa';
import { ErpBadge, ErpButton, ErpEmptyState, ErpListPage, ErpLoading, ErpInlineState, ErpSheet, type ErpColumn, type ErpMetric } from '@/components/erp';
import { departmentsAPI } from '@/lib/api';

interface Department {
  id: string;
  name: string;
  namePersian: string;
  description: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  _count?: {
    users: number;
  };
}

export default function DepartmentsManagementPage() {
  const [departments, setDepartments] = useState<Department[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedStatus, setSelectedStatus] = useState('');
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [departmentToDelete, setDepartmentToDelete] = useState<Department | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [deleteNotice, setDeleteNotice] = useState('');

  useEffect(() => {
    fetchDepartments();
  }, []);

  const fetchDepartments = async () => {
    try {
      setLoading(true);
      setError(null);

      const response = await departmentsAPI.getDepartments();
      if (response.data.success) {
        setDepartments(response.data.data);
      }
    } catch (error: any) {
      console.error('Error fetching departments:', error);
      setError(error.response?.data?.error || 'خطا در دریافت دپارتمان‌ها');
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteDepartment = (department: Department) => {
    setDeleteError('');
    setDeleteNotice('');
    setDepartmentToDelete(department);
    setShowDeleteModal(true);
  };

  const confirmDeleteDepartment = async () => {
    if (!departmentToDelete || deleting || (departmentToDelete._count?.users ?? 0) > 0) return;
    setDeleting(true);
    setDeleteError('');

    try {
      await departmentsAPI.deleteDepartment(departmentToDelete.id);
      setShowDeleteModal(false);
      setDepartmentToDelete(null);
      setDeleteNotice('دپارتمان با موفقیت حذف شد.');
      void fetchDepartments();
    } catch (error: any) {
      setDeleteError(error.response?.data?.error || 'خطا در حذف دپارتمان');
    } finally {
      setDeleting(false);
    }
  };

  const filteredDepartments = useMemo(() => {
    return departments.filter((department) => {
      const matchesSearch =
        department.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
        department.namePersian.includes(searchTerm) ||
        department.description.toLowerCase().includes(searchTerm.toLowerCase());

      const matchesStatus =
        !selectedStatus ||
        (selectedStatus === 'active' && department.isActive) ||
        (selectedStatus === 'inactive' && !department.isActive);

      return matchesSearch && matchesStatus;
    });
  }, [departments, searchTerm, selectedStatus]);

  const metrics: ErpMetric[] = [
    { label: 'کل دپارتمان‌ها', value: departments.length.toLocaleString('fa-IR'), icon: FaBuilding, tone: 'primary' },
    { label: 'فعال', value: departments.filter((department) => department.isActive).length.toLocaleString('fa-IR'), icon: FaCheck, tone: 'success' },
    { label: 'غیرفعال', value: departments.filter((department) => !department.isActive).length.toLocaleString('fa-IR'), icon: FaTimes, tone: 'danger' },
    { label: 'کل کاربران', value: departments.reduce((sum, department) => sum + (department._count?.users || 0), 0).toLocaleString('fa-IR'), icon: FaUsers, tone: 'purple' },
  ];

  const columns: ErpColumn<Department>[] = [
    {
      id: 'name',
      header: 'نام انگلیسی',
      priority: 'primary',
      cell: (department) => (
        <div>
          <p className="font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">{department.name}</p>
          <p className="mt-1 text-xs text-[var(--sds-text-secondary)] dark:text-[var(--sds-text-muted)]">{department.namePersian}</p>
        </div>
      ),
    },
    {
      id: 'description',
      header: 'توضیحات',
      mobileLabel: 'توضیحات',
      priority: 'secondary',
      cell: (department) => <span className="line-clamp-2 text-sm text-[var(--sds-text-secondary)] dark:text-[var(--sds-text-muted)]">{department.description || 'بدون توضیح'}</span>,
    },
    {
      id: 'users',
      header: 'تعداد کاربران',
      mobileLabel: 'کاربران',
      priority: 'meta',
      align: 'center',
      cell: (department) => (
        <span className="inline-flex items-center gap-2 text-sm">
          <FaUsers className="h-4 w-4 text-[var(--sds-text-muted)]" />
          {(department._count?.users || 0).toLocaleString('fa-IR')}
        </span>
      ),
    },
    {
      id: 'status',
      header: 'وضعیت',
      mobileLabel: 'وضعیت',
      priority: 'meta',
      cell: (department) => <ErpBadge tone={department.isActive ? 'success' : 'danger'}>{department.isActive ? 'فعال' : 'غیرفعال'}</ErpBadge>,
    },
    {
      id: 'createdAt',
      header: 'تاریخ ایجاد',
      mobileLabel: 'تاریخ ایجاد',
      priority: 'hidden-mobile',
      cell: (department) => new Date(department.createdAt).toLocaleDateString('fa-IR'),
    },
  ];

  if (loading) {
    return <ErpLoading />;
  }

  if (error) {
    return (
      <ErpEmptyState
        icon={FaBuilding}
        title="خطا در بارگذاری"
        description={error}
        action={{ label: 'تلاش دوباره', onClick: fetchDepartments, variant: 'solid', tone: 'primary' }}
      />
    );
  }

  return (
    <>
      {deleteNotice && <ErpInlineState kind="success" title={deleteNotice} />}
      <ErpListPage
        eyebrow="مدیریت سازمان"
        title="مدیریت دپارتمان‌ها"
        metrics={metrics}
        actions={[
          { label: 'دپارتمان جدید', href: '/dashboard/departments/create', icon: FaPlus, tone: 'primary', variant: 'solid' },
          { label: 'مدیریت کاربران', href: '/dashboard/hr/users', icon: FaUsers, tone: 'neutral', variant: 'outline' },
          { label: 'دانلود', icon: FaDownload, tone: 'neutral', variant: 'ghost', title: 'دانلود' },
        ]}
        filters={[
          {
            id: 'search',
            label: 'جستجو',
            type: 'search',
            value: searchTerm,
            placeholder: 'جستجو بر اساس نام یا توضیحات...',
            onChange: setSearchTerm,
          },
          {
            id: 'status',
            label: 'وضعیت',
            type: 'select',
            value: selectedStatus,
            onChange: setSelectedStatus,
            options: [
              { label: 'همه وضعیت‌ها', value: '' },
              { label: 'فعال', value: 'active' },
              { label: 'غیرفعال', value: 'inactive' },
            ],
          },
        ]}
        rows={filteredDepartments}
        rowKey={(department) => department.id}
        columns={columns}
        rowActions={(department) => [
          { label: 'مشاهده جزئیات', href: `/dashboard/departments/${department.id}`, icon: FaEye, title: 'مشاهده جزئیات' },
          { label: 'ویرایش', href: `/dashboard/departments/${department.id}/edit`, icon: FaEdit, title: 'ویرایش' },
          { label: 'حذف', onClick: () => handleDeleteDepartment(department), icon: FaTrash, tone: 'danger', title: 'حذف' },
        ]}
        emptyState={<ErpEmptyState icon={FaBuilding} title="دپارتمانی یافت نشد" description="عبارت جستجو یا فیلتر وضعیت را تغییر دهید." />}
      />

      <ErpSheet open={showDeleteModal && Boolean(departmentToDelete)} onClose={() => setShowDeleteModal(false)}
        title="حذف دپارتمان" presentation="modal" pending={deleting}>
        {departmentToDelete && <div className="space-y-4">
          <p className="sds-text-secondary text-sm leading-6">
            دپارتمان <strong>{departmentToDelete.namePersian}</strong> حذف می‌شود. این عملیات قابل بازگشت نیست.
          </p>
          {(departmentToDelete._count?.users ?? 0) > 0 && (
            <ErpInlineState kind="stale" title="پیش از حذف، کاربران این دپارتمان را منتقل کنید." />
          )}
          {deleteError && <ErpInlineState kind="error" title={deleteError} />}
          <div className="grid gap-2 sm:grid-cols-2">
            <ErpButton label="حذف" onClick={confirmDeleteDepartment}
              disabled={deleting || (departmentToDelete._count?.users ?? 0) > 0} tone="danger" />
            <ErpButton label="انصراف" onClick={() => setShowDeleteModal(false)} variant="outline" disabled={deleting} />
          </div>
        </div>}
      </ErpSheet>
    </>
  );
}
