'use client';

import { formatInventoryMeasurement } from '@/features/inventory/master-data/measurement';

import { contractNavigationStorage } from '@/features/contract-creation/utils/contractNavigationStorage';
import { ErpCard, ErpCheckbox, ErpField as SalesAuthoringField, ErpFieldView, ErpGlassWorkflowProgress, ErpInput, ErpPressable, ErpAdaptiveSelect } from '@/components/erp';
import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import {
  FaCheck,
  FaTimes,
  FaCut,
  FaGem,
  FaRuler,
  FaMountain,
  FaPaintBrush,
  FaPalette,
  FaCode
} from 'react-icons/fa';
import { salesAPI, inventoryAPI } from '@/lib/api';
import SuccessModal from '@/components/SuccessModal';
import ErrorModal from '@/components/ErrorModal';
import { WizardNavigation } from '@/features/contract-creation/components/shared/WizardNavigation';
import { SalesAuthoringPage, SalesAuthoringSection } from '@/features/sales/authoring/SalesAuthoringUi';
import { getSalesErrorSummary, getSalesOperationalErrorKind, getSalesOperationalErrorMessage, mapProductCreationValidationErrors } from '@/features/sales/salesOperationalError';

// Stone type definitions
const STONE_TYPES = [
  { value: 'LONGITUDINAL', label: 'سنگ های طولی', description: 'عرض و ضخامت مشخص با طول‌های مختلف' },
  { value: 'DIMENSIONAL', label: 'سنگ حکمی', description: 'عرض، ضخامت و طول مشخص' },
  { value: 'TILE', label: 'سنگ تایل', description: 'برش‌های استاندارد مثل 60×60 یا 120×120' },
  { value: 'SLAB', label: 'سنگ اسلب', description: 'سنگ‌های بزرگ‌تر از تایل' },
  { value: 'VOLUMETRIC', label: 'سنگ های حجمی', description: 'قطر معمولاً بیش از 6 سانتی‌متر' }
];

// Unit options
const UNITS = [
  { value: 'mm', label: 'میلی‌متر' },
  { value: 'cm', label: 'سانتی‌متر' },
  { value: 'm', label: 'متر' }
];

// Wizard step definitions
const WIZARD_STEPS = [
  {
    id: 1,
    title: 'نوع برش',
    titleEn: 'Cut Type',
    icon: FaCut,
    description: 'انتخاب نوع سنگ'
  },
  {
    id: 2,
    title: 'جنس سنگ',
    titleEn: 'Stone Material',
    icon: FaGem,
    description: 'نوع جنس سنگ'
  },
  {
    id: 3,
    title: 'عرض برش',
    titleEn: 'Cut Width',
    icon: FaRuler,
    description: 'عرض سنگ'
  },
  {
    id: 4,
    title: 'ضخامت',
    titleEn: 'Thickness',
    icon: FaRuler,
    description: 'ضخامت سنگ'
  },
  {
    id: 5,
    title: 'معدن یا اسم سنگ',
    titleEn: 'Mine or Stone Name',
    icon: FaMountain,
    description: 'معدن یا نام سنگ'
  },
  {
    id: 6,
    title: 'نوع پرداخت',
    titleEn: 'Finish Type',
    icon: FaPaintBrush,
    description: 'نوع پرداخت'
  },
  {
    id: 7,
    title: 'خصوصیات یا رنگ',
    titleEn: 'Properties or Color',
    icon: FaPalette,
    description: 'خصوصیات یا رنگ'
  }
];

const PRODUCT_ERROR_STEPS: Record<string, number> = {
  cutType: 1,
  stoneMaterial: 2,
  cutWidth: 3,
  motherLengthValue: 3,
  thickness: 4,
  mine: 5,
  finishType: 6,
  color: 7,
  contractVisibility: 7,
};

type ContractVisibilityOption = 'longitudinal' | 'stair' | 'slab' | 'volumetric';

const CONTRACT_VISIBILITY_OPTIONS: Array<{
  id: ContractVisibilityOption;
  label: string;
  description: string;
}> = [
  { id: 'longitudinal', label: 'طولی', description: 'نمایش در قراردادهای سنگ طولی' },
  { id: 'stair', label: 'سنگ پله', description: 'نمایش در قراردادهای پله' },
  { id: 'slab', label: 'اسلب', description: 'نمایش در قراردادهای اسلب' },
  { id: 'volumetric', label: 'کیوبیک و قطعات آماده', description: 'نمایش در قراردادهای کیوبیک و قطعات آماده' }
];

const EMPTY_CONTRACT_VISIBILITY: Record<ContractVisibilityOption, boolean> = {
  longitudinal: false,
  stair: false,
  slab: false,
  volumetric: false
};

const normalizePersianText = (input?: string | null) => (input || '')
  .replace(/ي/g, 'ی')
  .replace(/ك/g, 'ک')
  .replace(/\s+/g, ' ')
  .trim();

const getDefaultContractVisibilityForCutType = (cutType?: MasterDataItem | null): Record<ContractVisibilityOption, boolean> => {
  const label = normalizePersianText(`${cutType?.namePersian || ''} ${cutType?.name || ''}`);

  if (label.includes('اسلب')) {
    return { ...EMPTY_CONTRACT_VISIBILITY, slab: true };
  }

  if (label.includes('کیوبیک') || label.includes('قطعات آماده') || label.includes('حجمی')) {
    return { ...EMPTY_CONTRACT_VISIBILITY, volumetric: true };
  }

  if (label.includes('طولی') || label.includes('تایل')) {
    return { ...EMPTY_CONTRACT_VISIBILITY, longitudinal: true, stair: true };
  }

  return { ...EMPTY_CONTRACT_VISIBILITY };
};

interface MasterDataItem {
  id: string;
  code: string;
  name?: string;
  namePersian: string;
  description?: string;
  value?: number;
  unit?: string;
  isActive: boolean;
}

type MasterDataKey = 'cutTypes' | 'stoneMaterials' | 'cutWidths' | 'thicknesses' | 'mines' | 'finishTypes' | 'colors';

interface SearchableDropdownProps {
  type: MasterDataKey;
  label: string;
  placeholder: string;
  error?: string;
  selectedItem: MasterDataItem | null;
  filteredData: MasterDataItem[];
  searchTerm: string;
  onSearchChange: (type: MasterDataKey, value: string) => void;
  onSelect: (type: MasterDataKey, item: MasterDataItem) => void;
}

const SearchableDropdown = ({
  type,
  label,
  placeholder,
  error,
  selectedItem,
  filteredData,
  searchTerm,
  onSearchChange,
  onSelect
}: SearchableDropdownProps) => (
  <div className="space-y-4">
    <div>
      <SalesAuthoringField label={label} error={error} required>
        <ErpInput
          id={`${type}-search`}
          type="text"
          placeholder={placeholder}
          value={searchTerm}
          onChange={(e) => onSearchChange(type, e.target.value)}
        />
      </SalesAuthoringField>

      <ErpCard className="mt-4 max-h-60 overflow-y-auto p-0">
        {filteredData.length === 0 ? (
          <div className="text-center py-8">
            <p className="text-[var(--sds-text-secondary)] dark:text-[var(--sds-text-muted)]">
              {searchTerm ? 'هیچ آیتمی با این جستجو یافت نشد' : 'هیچ آیتمی موجود نیست'}
            </p>
          </div>
        ) : (
          filteredData.map((item) => (
            <ErpPressable
              type="button"
              key={item.id}
              onClick={() => onSelect(type, item)}
              tone={selectedItem?.id === item.id ? 'primary' : 'neutral'}
              variant={selectedItem?.id === item.id ? 'soft' : 'ghost'}
              aria-pressed={selectedItem?.id === item.id}
              className="block w-full border-b p-4 text-right"
            >
              <div className="flex justify-between items-start">
                <div>
                  <h4 className="font-medium text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">
                    {item.namePersian}
                  </h4>
                  <p className="text-sm text-[var(--sds-text-secondary)] dark:text-[var(--sds-text-muted)]">
                    کد: <bdi dir="ltr">{item.code}</bdi>
                    {item.value != null && item.unit && <> · <bdi>{formatInventoryMeasurement(item.value, item.unit)}</bdi></>}
                  </p>
                  {item.description && (
                    <p className="text-sm text-[var(--sds-text-secondary)] dark:text-[var(--sds-text-muted)] mt-1">
                      {item.description}
                    </p>
                  )}
                </div>
                {selectedItem?.id === item.id && (
                  <FaCheck className="text-[var(--sds-accent)]" />
                )}
              </div>
            </ErpPressable>
          ))
        )}
      </ErpCard>
    </div>

    {selectedItem && (
      <ErpCard tone="primary" className="p-4">
        <h4 className="font-medium text-[var(--sds-accent)] dark:text-[var(--sds-accent)] mb-2">انتخاب شده:</h4>
        <p className="text-[var(--sds-accent)] dark:text-[var(--sds-accent)]">
          <strong>{selectedItem.namePersian}</strong> (<bdi dir="ltr">{selectedItem.code}</bdi>)
          {selectedItem.value != null && selectedItem.unit && <> · <bdi>{formatInventoryMeasurement(selectedItem.value, selectedItem.unit)}</bdi></>}
        </p>
        {selectedItem.description && (
          <p className="text-sm text-[var(--sds-accent)] dark:text-[var(--sds-accent)] mt-1">
            {selectedItem.description}
          </p>
        )}
      </ErpCard>
    )}
  </div>
);

interface StoneProductWizardData {
  // Step 1: Cut Type
  cutTypeId: string;
  cutType: MasterDataItem | null;

  // Step 2: Stone Material
  stoneMaterialId: string;
  stoneMaterial: MasterDataItem | null;

  // Step 3: Cut Width
  cutWidthId: string;
  cutWidth: MasterDataItem | null;

  // Step 4: Thickness
  thicknessId: string;
  thickness: MasterDataItem | null;

  // Step 5: Mine or Stone Name
  mineId: string;
  mine: MasterDataItem | null;

  // Step 6: Finish Type
  finishTypeId: string;
  finishType: MasterDataItem | null;

  // Step 7: Properties or Color
  colorId: string;
  color: MasterDataItem | null;

  // Contract visibility
  contractVisibility: Record<ContractVisibilityOption, boolean>;
  motherLengthValue: string;
  preparedSalesUnit: 'count' | 'squareMeter' | 'ton';
  volumetricSalesUnit: 'count' | 'squareMeter' | 'ton';
}

export default function CreateStoneProductWizard() {
  const router = useRouter();
  const [currentStep, setCurrentStep] = useState(1);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [loadErrorKind, setLoadErrorKind] = useState<'error' | 'permission' | 'stale'>('error');
  const masterDataRequestSequenceRef = useRef(0);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!Object.values(errors).some(Boolean)) return;
    const frame = window.requestAnimationFrame(() => {
      const firstInvalidField = document.querySelector<HTMLElement>('[aria-invalid="true"]');
      firstInvalidField?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [currentStep, errors]);

  // Master data state
  const [masterData, setMasterData] = useState({
    cutTypes: [] as MasterDataItem[],
    stoneMaterials: [] as MasterDataItem[],
    cutWidths: [] as MasterDataItem[],
    thicknesses: [] as MasterDataItem[],
    mines: [] as MasterDataItem[],
    finishTypes: [] as MasterDataItem[],
    colors: [] as MasterDataItem[]
  });

  // Search state for each step
  const [searchTerms, setSearchTerms] = useState({
    cutTypes: '',
    stoneMaterials: '',
    cutWidths: '',
    thicknesses: '',
    mines: '',
    finishTypes: '',
    colors: ''
  });

  // Modal state
  const [showSuccessModal, setShowSuccessModal] = useState(false);
  const [showErrorModal, setShowErrorModal] = useState(false);
  const [modalMessage, setModalMessage] = useState('');
  const [modalDetails, setModalDetails] = useState('');
  const [modalErrorKind, setModalErrorKind] = useState<'error' | 'permission' | 'stale'>('error');

  // Wizard data
  const [wizardData, setWizardData] = useState<StoneProductWizardData>({
    cutTypeId: '',
    cutType: null,
    stoneMaterialId: '',
    stoneMaterial: null,
    cutWidthId: '',
    cutWidth: null,
    thicknessId: '',
    thickness: null,
    mineId: '',
    mine: null,
    finishTypeId: '',
    finishType: null,
    colorId: '',
  color: null,
  contractVisibility: { ...EMPTY_CONTRACT_VISIBILITY },
  motherLengthValue: '',
  preparedSalesUnit: 'count',
  volumetricSalesUnit: 'ton'
  });

  // Load master data
  useEffect(() => {
    loadMasterData();
  }, []);

  const loadMasterData = async () => {
    const requestSequence = ++masterDataRequestSequenceRef.current;
    try {
      setLoading(true);

      // Load all master data in parallel
      const [
        cutTypesResponse,
        stoneMaterialsResponse,
        cutWidthsResponse,
        thicknessesResponse,
        minesResponse,
        finishTypesResponse,
        colorsResponse
      ] = await Promise.all([
        inventoryAPI.getCutTypes({ limit: 100, isActive: true }),
        inventoryAPI.getStoneMaterials({ limit: 100, isActive: true }),
        inventoryAPI.getCutWidths({ limit: 100, isActive: true }),
        inventoryAPI.getThicknesses({ limit: 100, isActive: true }),
        inventoryAPI.getMines({ limit: 100, isActive: true }),
        inventoryAPI.getFinishTypes({ limit: 100, isActive: true }),
        inventoryAPI.getColors({ limit: 100, isActive: true })
      ]);

      if (requestSequence !== masterDataRequestSequenceRef.current) return;

      const responses = [
        cutTypesResponse,
        stoneMaterialsResponse,
        cutWidthsResponse,
        thicknessesResponse,
        minesResponse,
        finishTypesResponse,
        colorsResponse
      ];
      const failedResponse = responses.find((response) => !response.data.success);
      if (failedResponse) {
        const failure = { response: failedResponse };
        setLoadErrorKind(getSalesOperationalErrorKind(failure));
        setLoadError(getSalesOperationalErrorMessage(failure, {
          failedAction: 'دریافت کامل گزینه‌های ساخت محصول',
          nextStep: 'گزینه‌های قبلی حفظ شده‌اند؛ دوباره تلاش کنید.'
        }));
        return;
      }

      setMasterData({
        cutTypes: cutTypesResponse.data.data,
        stoneMaterials: stoneMaterialsResponse.data.data,
        cutWidths: cutWidthsResponse.data.data,
        thicknesses: thicknessesResponse.data.data,
        mines: minesResponse.data.data,
        finishTypes: finishTypesResponse.data.data,
        colors: colorsResponse.data.data
      });
      setLoadError('');
      setLoadErrorKind('error');
    } catch (error) {
      if (requestSequence !== masterDataRequestSequenceRef.current) return;
      console.error('Error loading master data:', error);
      setLoadErrorKind(getSalesOperationalErrorKind(error));
      setLoadError(getSalesOperationalErrorMessage(error, {
        failedAction: 'دریافت گزینه‌های ساخت محصول',
        nextStep: 'اتصال را بررسی کنید و دوباره تلاش کنید.'
      }));
    } finally {
      if (requestSequence === masterDataRequestSequenceRef.current) setLoading(false);
    }
  };

  const updateWizardData = (field: keyof StoneProductWizardData, value: any) => {
    setWizardData(prev => ({
      ...prev,
      [field]: value
    }));
  };

  const selectMasterDataItem = (type: keyof typeof masterData, item: MasterDataItem) => {
    const fieldMap = {
      cutTypes: { idField: 'cutTypeId', itemField: 'cutType' },
      stoneMaterials: { idField: 'stoneMaterialId', itemField: 'stoneMaterial' },
      cutWidths: { idField: 'cutWidthId', itemField: 'cutWidth' },
      thicknesses: { idField: 'thicknessId', itemField: 'thickness' },
      mines: { idField: 'mineId', itemField: 'mine' },
      finishTypes: { idField: 'finishTypeId', itemField: 'finishType' },
      colors: { idField: 'colorId', itemField: 'color' }
    };

    const mapping = fieldMap[type];
    if (mapping) {
      setWizardData(prev => ({
        ...prev,
        [mapping.idField]: item.id,
        [mapping.itemField]: item,
        ...(type === 'cutTypes'
          ? { contractVisibility: getDefaultContractVisibilityForCutType(item) }
          : {})
      }));
    }
  };

  const toggleContractVisibility = (option: ContractVisibilityOption) => {
    setWizardData(prev => ({
      ...prev,
      contractVisibility: {
        ...prev.contractVisibility,
        [option]: !prev.contractVisibility[option]
      }
    }));
  };

  const updateSearchTerm = (type: keyof typeof searchTerms, value: string) => {
    setSearchTerms(prev => ({
      ...prev,
      [type]: value
    }));
  };

  // Filter functions for each master data type
  const getFilteredData = (type: keyof typeof masterData, searchTerm: string) => {
    const data = masterData[type];
    if (!searchTerm.trim()) return data;

    const searchLower = searchTerm.toLowerCase();
    return data.filter(item =>
      item.namePersian.toLowerCase().includes(searchLower) ||
      item.code.toLowerCase().includes(searchLower) ||
      (item.name && item.name.toLowerCase().includes(searchLower)) ||
      (item.description && item.description.toLowerCase().includes(searchLower))
    );
  };

  const validateCurrentStep = (): boolean => {
    const newErrors: Record<string, string> = {};

    switch (currentStep) {
      case 1:
        if (!wizardData.cutTypeId) {
          newErrors.cutType = 'انتخاب نوع برش الزامی است';
        }
        break;
      case 2:
        if (!wizardData.stoneMaterialId) {
          newErrors.stoneMaterial = 'انتخاب جنس سنگ الزامی است';
        }
        break;
      case 3:
        if (!wizardData.cutWidthId) {
          newErrors.cutWidth = 'انتخاب عرض برش الزامی است';
        }
        break;
      case 4:
        if (!wizardData.thicknessId) {
          newErrors.thickness = 'انتخاب ضخامت الزامی است';
        }
        break;
      case 5:
        if (!wizardData.mineId) {
          newErrors.mine = 'انتخاب معدن یا اسم سنگ الزامی است';
        }
        break;
      case 6:
        if (!wizardData.finishTypeId) {
          newErrors.finishType = 'انتخاب نوع پرداخت الزامی است';
        }
        break;
      case 7:
        if (!wizardData.colorId) {
          newErrors.color = 'انتخاب خصوصیات یا رنگ الزامی است';
        }
        if (!Object.values(wizardData.contractVisibility || {}).some(Boolean)) {
          newErrors.contractVisibility = 'حداقل یک قرارداد باید انتخاب شود';
        }
        if (
          wizardData.motherLengthValue &&
          (!Number.isFinite(Number(wizardData.motherLengthValue)) ||
            Number(wizardData.motherLengthValue) <= 0)
        ) {
          newErrors.motherLengthValue = 'طول مادر باید بیشتر از صفر باشد';
        }
        break;
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const goToNextStep = () => {
    if (validateCurrentStep()) {
      setCurrentStep(prev => Math.min(prev + 1, WIZARD_STEPS.length));
      setErrors({});
      // Clear search terms when moving to next step
      setSearchTerms({
        cutTypes: '',
        stoneMaterials: '',
        cutWidths: '',
        thicknesses: '',
        mines: '',
        finishTypes: '',
        colors: ''
      });
    }
  };

  const goToPreviousStep = () => {
    setCurrentStep(prev => Math.max(prev - 1, 1));
    setErrors({});
    // Clear search terms when moving to previous step
    setSearchTerms({
      cutTypes: '',
      stoneMaterials: '',
      cutWidths: '',
      thicknesses: '',
      mines: '',
      finishTypes: '',
      colors: ''
    });
  };

  const generateFinalCode = () => {
    return [
      wizardData.cutType?.code,
      wizardData.stoneMaterial?.code,
      wizardData.cutWidth?.code,
      wizardData.thickness?.code,
      wizardData.mine?.code,
      wizardData.finishType?.code,
      wizardData.color?.code
    ].filter(Boolean).join('');
  };

  const generateCanonicalProductName = () => {
    const widthLabel = wizardData.cutWidth?.value ? `ع${wizardData.cutWidth.value}` : '';
    const thicknessLabel = wizardData.thickness?.value ? `ض${wizardData.thickness.value}` : '';
    return [
      wizardData.cutType?.namePersian,
      wizardData.stoneMaterial?.namePersian,
      widthLabel,
      thicknessLabel,
      wizardData.mine?.namePersian,
      wizardData.finishType?.namePersian
    ].filter(Boolean).join(' ');
  };

  const handleCreateProduct = async () => {
    if (loading || !validateCurrentStep()) return;
    let created = false;
    try {
      setLoading(true);

      const finalCode = generateFinalCode();
      const canonicalProductName = generateCanonicalProductName();

      const productData = {
        code: finalCode,
        name: canonicalProductName,
        namePersian: canonicalProductName,
        cuttingDimensionCode: wizardData.cutType?.code || '',
        cuttingDimensionName: wizardData.cutType?.name || '',
        cuttingDimensionNamePersian: wizardData.cutType?.namePersian || '',
        stoneTypeCode: wizardData.stoneMaterial?.code || '',
        stoneTypeName: wizardData.stoneMaterial?.name || '',
        stoneTypeNamePersian: wizardData.stoneMaterial?.namePersian || '',
        widthCode: wizardData.cutWidth?.code || '',
        widthValue: wizardData.cutWidth?.value || 0,
        widthName: wizardData.cutWidth?.value ? `ع${wizardData.cutWidth.value}` : '',
        motherLengthValue: wizardData.motherLengthValue
          ? Number(wizardData.motherLengthValue)
          : null,
        thicknessCode: wizardData.thickness?.code || '',
        thicknessValue: wizardData.thickness?.value || 0,
        thicknessName: wizardData.thickness?.value ? `ض${wizardData.thickness.value}` : '',
        mineCode: wizardData.mine?.code || '',
        mineName: wizardData.mine?.name || '',
        mineNamePersian: wizardData.mine?.namePersian || '',
        finishCode: wizardData.finishType?.code || '',
        finishName: wizardData.finishType?.name || '',
        finishNamePersian: wizardData.finishType?.namePersian || '',
        colorCode: wizardData.color?.code || '',
        colorName: wizardData.color?.name || '',
        colorNamePersian: wizardData.color?.namePersian || '',
        qualityCode: 'QUALITY-001', // Default quality
        qualityName: 'Standard',
        qualityNamePersian: 'استاندارد',
        currency: 'ریال',
        isAvailable: true,
        description: `سنگ ${wizardData.cutType?.namePersian} از جنس ${wizardData.stoneMaterial?.namePersian} با عرض ${wizardData.cutWidth?.value || 0} ${wizardData.cutWidth?.unit || 'cm'} و ضخامت ${wizardData.thickness?.value || 0} ${wizardData.thickness?.unit || 'cm'}`,
        images: [],
        isActive: true,
        availableInLongitudinalContracts: wizardData.contractVisibility.longitudinal,
        availableInStairContracts: wizardData.contractVisibility.stair,
        availableInSlabContracts: wizardData.contractVisibility.slab,
        availableInVolumetricContracts: wizardData.contractVisibility.volumetric,
        preparedSalesUnit: wizardData.preparedSalesUnit,
        volumetricSalesUnit: wizardData.volumetricSalesUnit
      };

      console.log('Sending product data:', JSON.stringify(productData, null, 2));
      const response = await salesAPI.createProduct(productData);

      if (response.data.success) {
        created = true;
        setModalMessage('محصول با موفقیت ایجاد شد!');
        setShowSuccessModal(true);
        // Keep submit protected while the success dialog hands off to the destination.
        setTimeout(() => {
          // Check if we should return to contract wizard
          const urlParams = new URLSearchParams(window.location.search);
          const returnTo = urlParams.get('returnTo');
          const step = urlParams.get('step');

          if (returnTo === 'contract' && step) {
            // Redirect back to contract wizard
            router.push(`/dashboard/sales/contracts/create?returnTo=contract&step=${step}`);
          } else {
            // Default redirect to products list
            router.push('/dashboard/sales/products');
          }
        }, 2000);
      } else {
        const failure = { response };
        setModalMessage('ایجاد محصول انجام نشد');
        setModalErrorKind(getSalesOperationalErrorKind(failure));
        setModalDetails(getSalesOperationalErrorMessage(failure, {
          failedAction: 'ایجاد محصول',
          nextStep: 'مشخصات محصول را بررسی کنید و دوباره تلاش کنید.',
          preserveInput: true,
          uncertainMutation: true
        }));
        setShowErrorModal(true);
      }
    } catch (error: any) {
      console.error('Error creating product:', error);

      // Show detailed error message from backend
      if (error.response?.data?.details) {
        const errorDetails = error.response.data.details;
        const fieldErrors = mapProductCreationValidationErrors(errorDetails);
        if (Object.keys(fieldErrors).length > 0) {
          setErrors(fieldErrors);
          const firstStep = Math.min(...Object.keys(fieldErrors).map((field) => PRODUCT_ERROR_STEPS[field] || 7));
          setCurrentStep(firstStep);
          return;
        }
      }
      setModalMessage('ایجاد محصول انجام نشد');
      setModalErrorKind(getSalesOperationalErrorKind(error));
      setModalDetails(getSalesOperationalErrorMessage(error, {
        failedAction: 'ایجاد محصول',
        nextStep: 'مشخصات محصول را بررسی کنید و دوباره تلاش کنید.',
        preserveInput: true,
        uncertainMutation: true
      }));
      setShowErrorModal(true);
    } finally {
      if (!created) setLoading(false);
    }
  };

  const renderStepContent = () => {
    switch (currentStep) {
      case 1:
        return (
          <div className="space-y-6">
            <SearchableDropdown
              type="cutTypes"
              label="نوع برش"
              placeholder="جستجو در نوع برش..."
              error={errors.cutType}
              selectedItem={wizardData.cutType}
              filteredData={getFilteredData('cutTypes', searchTerms.cutTypes)}
              searchTerm={searchTerms.cutTypes}
              onSearchChange={updateSearchTerm}
              onSelect={selectMasterDataItem}
            />
          </div>
        );

      case 2:
        return (
          <div className="space-y-6">
            <SearchableDropdown
              type="stoneMaterials"
              label="جنس سنگ"
              placeholder="جستجو در جنس سنگ..."
              error={errors.stoneMaterial}
              selectedItem={wizardData.stoneMaterial}
              filteredData={getFilteredData('stoneMaterials', searchTerms.stoneMaterials)}
              searchTerm={searchTerms.stoneMaterials}
              onSearchChange={updateSearchTerm}
              onSelect={selectMasterDataItem}
            />
          </div>
        );

      case 3:
        return (
          <div className="space-y-6">
            <SearchableDropdown
              type="cutWidths"
              label="عرض برش"
              placeholder="جستجو در عرض برش..."
              error={errors.cutWidth}
              selectedItem={wizardData.cutWidth}
              filteredData={getFilteredData('cutWidths', searchTerms.cutWidths)}
              searchTerm={searchTerms.cutWidths}
              onSearchChange={updateSearchTerm}
              onSelect={selectMasterDataItem}
            />
          </div>
        );

      case 4:
        return (
          <div className="space-y-6">
            <SearchableDropdown
              type="thicknesses"
              label="ضخامت"
              placeholder="جستجو در ضخامت..."
              error={errors.thickness}
              selectedItem={wizardData.thickness}
              filteredData={getFilteredData('thicknesses', searchTerms.thicknesses)}
              searchTerm={searchTerms.thicknesses}
              onSearchChange={updateSearchTerm}
              onSelect={selectMasterDataItem}
            />
          </div>
        );

      case 5:
        return (
          <div className="space-y-6">
            <SearchableDropdown
              type="mines"
              label="معدن یا اسم سنگ"
              placeholder="جستجو در معدن یا اسم سنگ..."
              error={errors.mine}
              selectedItem={wizardData.mine}
              filteredData={getFilteredData('mines', searchTerms.mines)}
              searchTerm={searchTerms.mines}
              onSearchChange={updateSearchTerm}
              onSelect={selectMasterDataItem}
            />
          </div>
        );

      case 6:
        return (
          <div className="space-y-6">
            <SearchableDropdown
              type="finishTypes"
              label="نوع پرداخت"
              placeholder="جستجو در نوع پرداخت..."
              error={errors.finishType}
              selectedItem={wizardData.finishType}
              filteredData={getFilteredData('finishTypes', searchTerms.finishTypes)}
              searchTerm={searchTerms.finishTypes}
              onSearchChange={updateSearchTerm}
              onSelect={selectMasterDataItem}
            />
          </div>
        );

      case 7:
        return (
          <div className="space-y-6">
            <SearchableDropdown
              type="colors"
              label="خصوصیات یا رنگ"
              placeholder="جستجو در خصوصیات یا رنگ..."
              error={errors.color}
              selectedItem={wizardData.color}
              filteredData={getFilteredData('colors', searchTerms.colors)}
              searchTerm={searchTerms.colors}
              onSearchChange={updateSearchTerm}
              onSelect={selectMasterDataItem}
            />

            <SalesAuthoringField label="طول مادر (متر)" error={errors.motherLengthValue}>
              <ErpInput
                value={wizardData.motherLengthValue}
                onChange={(event) => updateWizardData('motherLengthValue', event.target.value)}
                inputMode="decimal"
              />
            </SalesAuthoringField>

            {/* Final Code Preview */}
            <ErpFieldView label="کد نهایی محصول" value={<span className="font-mono">{generateFinalCode()}</span>} tone="primary" />

            <ErpCard className="p-4">
              <h3 className="sds-text-primary mb-3 text-sm font-medium">قراردادهای موجود</h3>
              <p className="text-sm text-[var(--sds-text-secondary)] dark:text-[var(--sds-text-muted)] mb-4">
                مشخص کنید این محصول در کدام فرایندهای ایجاد قرارداد نمایش داده شود.
              </p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {CONTRACT_VISIBILITY_OPTIONS.map(option => {
                  const checked = wizardData.contractVisibility[option.id];
                  return (
                    <ErpCheckbox
                      key={option.id}
                      checked={checked}
                      onChange={() => toggleContractVisibility(option.id)}
                      aria-describedby={errors.contractVisibility ? 'contract-visibility-error' : undefined}
                      label={<span><span className="block font-medium">{option.label}</span><span className="sds-text-muted block text-xs">{option.description}</span></span>}
                      className="items-start p-3"
                    />
                  );
                })}
              </div>
              {errors.contractVisibility && (
                <p id="contract-visibility-error" role="alert" className="text-[var(--sds-danger)] text-sm mt-2">{errors.contractVisibility}</p>
              )}
            </ErpCard>
            <div className="grid gap-4 md:grid-cols-2">
              <SalesAuthoringField label="واحد فروش محصول آماده">
                <ErpAdaptiveSelect label="واحد فروش محصول آماده" value={wizardData.preparedSalesUnit}
                  onValueChange={value => updateWizardData('preparedSalesUnit', value as StoneProductWizardData['preparedSalesUnit'])}>
                  <option value="count">عدد</option><option value="squareMeter">مترمربع</option><option value="ton">تن</option>
                </ErpAdaptiveSelect>
              </SalesAuthoringField>
              <SalesAuthoringField label="واحد فروش محصول حجمی">
                <ErpAdaptiveSelect label="واحد فروش محصول حجمی" value={wizardData.volumetricSalesUnit}
                  onValueChange={value => updateWizardData('volumetricSalesUnit', value as StoneProductWizardData['volumetricSalesUnit'])}>
                  <option value="count">عدد</option><option value="squareMeter">مترمربع</option><option value="ton">تن</option>
                </ErpAdaptiveSelect>
              </SalesAuthoringField>
            </div>
          </div>
        );

      default:
        return null;
    }
  };

  const returnToContract = () => {
    const savedState = contractNavigationStorage.getItem('contractWizardState');
    if (savedState) {
      const { currentStep: contractStep } = JSON.parse(savedState);
      router.push(`/dashboard/sales/contracts/create?returnTo=contract&step=${contractStep}`);
      return;
    }
    router.push('/dashboard/sales/contracts/create');
  };
  const isReturningToContract = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('returnTo') === 'contract';

  return (
    <SalesAuthoringPage
      appearance="glass"
      title="ایجاد محصول سنگ"
      backHref="/dashboard/sales/products"
      actions={isReturningToContract ? [{ label: 'لغو و بازگشت به قرارداد', icon: FaTimes, tone: 'danger', variant: 'outline', disabled: loading, onClick: returnToContract }] : []}
      feedback={loadError
        ? { kind: loadErrorKind, title: loadError, action: { label: 'تلاش دوباره', onClick: loadMasterData } }
        : getSalesErrorSummary(errors)
          ? { kind: 'error', title: getSalesErrorSummary(errors) }
        : currentStep > 1 || Boolean(wizardData.cutTypeId)
          ? { kind: 'stale', title: 'اطلاعات این محصول تا ثبت نهایی ذخیره نمی‌شوند.' }
          : undefined}
    >
      <ErpGlassWorkflowProgress currentStep={currentStep} ariaLabel="مراحل ایجاد محصول" disabled={loading}
        steps={WIZARD_STEPS.map(({ id, title, icon }) => ({ id, label: `${id.toLocaleString('fa-IR')} · ${title}`, icon, disabled: id > currentStep }))}
        onStepClick={step => { if (!loading && step < currentStep) setCurrentStep(step); }} />
      <SalesAuthoringSection title={WIZARD_STEPS[currentStep - 1].title}>
        {renderStepContent()}
        <WizardNavigation
          currentStep={currentStep}
          totalSteps={WIZARD_STEPS.length}
          onPrevious={goToPreviousStep}
          onNext={goToNextStep}
          onSubmit={handleCreateProduct}
          loading={loading}
          canGoPrevious={currentStep > 1}
          inline
          labels={{
            previous: 'مرحله قبل',
            next: 'مرحله بعد',
            submit: 'ایجاد محصول',
            submitting: 'در حال ایجاد...'
          }}
        />
      </SalesAuthoringSection>
      {/* Success Modal */}
      <SuccessModal
        isOpen={showSuccessModal}
        onClose={() => setShowSuccessModal(false)}
        title="محصول ایجاد شد"
        message={modalMessage}
        buttonText="باشه"
        autoClose={true}
        autoCloseDelay={2000}
      />

      {/* Error Modal */}
      <ErrorModal
        isOpen={showErrorModal}
        onClose={() => setShowErrorModal(false)}
        title="ایجاد محصول انجام نشد"
        message={modalMessage}
        details={modalDetails}
        kind={modalErrorKind}
        buttonText="بستن"
      />
    </SalesAuthoringPage>
  );
}
