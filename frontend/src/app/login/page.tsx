'use client';
import { ErpButton, ErpCard, ErpField, ErpIconButton, ErpInlineState, ErpInput } from '@/components/erp';
import { useState } from 'react';
import { FaArrowLeft, FaEye, FaEyeSlash } from 'react-icons/fa';
import { ErpPublicPage } from '@/components/erp/ErpPublicPage';
import { authAPI } from '@/lib/api';

export default function LoginPage() {
  const [formData, setFormData] = useState({
    identifier: '',
    password: ''
  });
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setFormData(prev => ({
      ...prev,
      [name]: value
    }));

    // Clear error when user starts typing
    if (errors[name]) {
      setErrors(prev => ({
        ...prev,
        [name]: ''
      }));
    }
  };

  const validateForm = () => {
    const newErrors: Record<string, string> = {};

    if (!formData.identifier.trim()) {
      newErrors.identifier = 'ایمیل، نام کاربری یا شماره تماس الزامی است';
    }

    if (!formData.password.trim()) {
      newErrors.password = 'رمز عبور الزامی است';
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!validateForm()) {
      return;
    }

    setLoading(true);
    try {
      const response = await authAPI.login(formData.identifier, formData.password);
      const data = response.data;

      if (data.success) {
        const storedReturnTo = sessionStorage.getItem('post-login-return-to');
        const returnTo = storedReturnTo?.startsWith('/dashboard') && !storedReturnTo.startsWith('//')
          ? storedReturnTo
          : '/dashboard';
        sessionStorage.removeItem('post-login-return-to');
        // Authentication providers live above this route. A document navigation
        // makes every provider read the newly issued HttpOnly session before any
        // protected workspace or realtime request can start.
        window.location.assign(data.data.mustChangePassword ? '/change-password' : returnTo);
      } else {
        setErrors({ general: data.error || 'ورود ناموفق بود' });
      }
    } catch (error: any) {
      if (error.response?.data?.error) {
        setErrors({ general: error.response.data.error });
      } else if (error.code === 'ECONNREFUSED' || error.message.includes('Network Error')) {
        setErrors({ general: 'خطا در اتصال به سرور. لطفا اتصال اینترنت و سرویس را بررسی کنید.' });
      } else {
        setErrors({ general: 'خطا در ورود به حساب' });
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <ErpPublicPage title="ورود به حساب" compact>
      <ErpCard className="mx-auto max-w-md p-5 sm:p-8">
        <form onSubmit={handleSubmit} className="space-y-5">
          {errors.general && <ErpInlineState kind="error" title={errors.general} />}
          <ErpField label="ایمیل، نام کاربری یا شماره تماس" error={errors.identifier}>
            <ErpInput
              name="identifier"
              value={formData.identifier}
              onChange={handleInputChange}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              dir="auto"
            />
          </ErpField>
          <ErpField
            label="رمز عبور"
            error={errors.password}
            action={<ErpIconButton
              label={showPassword ? 'پنهان‌کردن رمز' : 'نمایش رمز'}
              icon={showPassword ? FaEyeSlash : FaEye}
              onClick={() => setShowPassword(current => !current)}
            />}
          >
            <ErpInput
              type={showPassword ? 'text' : 'password'}
              name="password"
              value={formData.password}
              onChange={handleInputChange}
              autoComplete="current-password"
              dir="ltr"
            />
          </ErpField>
          <ErpButton
            type="submit"
            label={loading ? 'در حال ورود…' : 'ورود'}
            icon={FaArrowLeft}
            disabled={loading}
            variant="solid"
            className="w-full"
          />
        </form>
        <p className="sds-text-secondary mt-5 text-sm leading-6">
          برای ایجاد حساب یا بازیابی رمز با مدیر سیستم تماس بگیرید.
        </p>
      </ErpCard>
    </ErpPublicPage>
  );
}
