import { fromIsoDate } from "@/features/hr/hrUi";

export const applicantInformationGroupLabels: Record<string, string> = {
  CASE_SUMMARY: "خلاصه پرونده",
  IDENTITY_CONTACT: "اطلاعات هویتی و تماس",
  EDUCATION_SKILLS_LANGUAGES: "تحصیلات، مهارت‌ها و زبان‌ها",
  WORK_HISTORY: "سوابق شغلی",
  APPLICATION_ANSWERS: "پاسخ‌های فرم درخواست",
  DOCUMENTS_FILES: "مدارک و فایل‌ها",
};

export const applicantBirthDateDisplay = (value?: string | null) =>
  value ? fromIsoDate(value) : "—";
