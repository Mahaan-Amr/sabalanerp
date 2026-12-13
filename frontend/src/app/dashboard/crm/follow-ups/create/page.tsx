'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  ErpButton, ErpCheckbox, ErpDisclosure, ErpField, ErpFieldView, ErpGlassDropdowns,
  ErpInlineState, ErpPage, ErpPersianDateField, ErpSearchableSelect, ErpSection, ErpTextarea,
} from '@/components/erp';
import { ModelDraftRecovery } from '@/components/ModelDraftRecovery';
import { CrmCustomerPicker } from '@/features/crm/customer-workflow/CrmCustomerPicker';
import { parseFollowUpDraft } from '@/features/crm/followUpDraft';
import { FollowUpDraftMedia } from '@/features/crm/FollowUpDraftMedia';
import { crmAPI } from '@/lib/api';
import { CRM_COMMUNICATION_TYPES, CRM_WORK_TYPES, persianDateTimeToApiDate } from '@/lib/crmPipeline';
import { useModelDraftRecovery } from '@/lib/useModelDraftRecovery';

type FollowUpDraft = ReturnType<typeof parseFollowUpDraft>;
type ProjectOption = { id: string; customerId: string; title: string; workType: string };
type ProjectResults = { customerId: string; rows: ProjectOption[]; failed?: boolean };

const followUpsHref = (id: string | null) => `/dashboard/crm/follow-ups${id ? `?customerId=${encodeURIComponent(id)}` : ''}`;

export default function CreateFollowUpPage() {
  const router = useRouter();
  const search = useSearchParams();
  const contactId = search.get('customerId');
  const projectId = search.get('projectId');
  const backHref = projectId ? `/dashboard/crm/potential-projects/${encodeURIComponent(projectId)}` : followUpsHref(contactId);
  const [results, setResults] = useState<ProjectResults>();
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [submissionUncertain, setSubmissionUncertain] = useState(false);
  const [error, setError] = useState('');
  const [recording, setRecording] = useState(false);
  const [voice, setVoice] = useState<File | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const submitLock = useRef(false);
  const [form, setForm] = useState<FollowUpDraft>({
    customerId: contactId || '',
    potentialProjectId: projectId || '',
    communicationType: CRM_COMMUNICATION_TYPES[0],
    workType: '',
    happenedAt: '',
    summary: '',
    outcome: '',
    hasNextAction: true,
    noNextActionReason: '',
    nextTitle: '',
    nextCommunicationType: '',
    nextDueAt: '',
    nextInstructions: '',
  });
  const initialDraft = useRef(JSON.stringify(form));
  const draftEmpty = JSON.stringify(form) === initialDraft.current;
  const draftRecovery = useModelDraftRecovery({
    workflow: 'crm-follow-up-create', route: '/dashboard/crm/follow-ups/create', baseVersion: 'new',
    record: JSON.stringify([contactId || '', projectId || '']), model: form, empty: draftEmpty,
    active: true, busy: saving || recording, submissionUncertain, parse: parseFollowUpDraft, restore: setForm,
  });

  useEffect(() => {
    if (!form.customerId) return;
    const controller = new AbortController();
    const customerId = form.customerId;
    crmAPI.getPotentialProjects({ customerId, limit: 100 }, controller.signal).then(({ data }) => {
      if (!controller.signal.aborted) setResults({ customerId, rows: data.data ?? [] });
    }).catch((failure: { response?: { status?: number } }) => {
      if (controller.signal.aborted) return;
      setResults({ customerId, rows: [], failed: failure.response?.status !== 403 });
    });
    return () => controller.abort();
  }, [form.customerId, retry]);

  const projectResults = results?.customerId === form.customerId ? results : undefined;
  const projects = projectResults?.rows ?? [];
  const selectedProject = projects.find(project => project.id === form.potentialProjectId);

  const update = <Key extends keyof FollowUpDraft>(key: Key, value: FollowUpDraft[Key]) =>
    setForm(previous => ({ ...previous, [key]: value }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submissionUncertain || recording || submitLock.current) return;
    if (!form.customerId || !form.communicationType || (!form.summary.trim() && !voice)) {
      setError('مخاطب، نوع ارتباط و یک یادداشت یا خلاصه صوتی را وارد کنید.');
      return;
    }
    const instructions = form.nextInstructions.trim() || form.nextTitle.trim();
    const dueAt = persianDateTimeToApiDate(form.nextDueAt);
    if (form.hasNextAction && (!instructions || !dueAt)) {
      setError('اقدام بعدی و زمان انجام آن را مشخص کنید.');
      return;
    }
    submitLock.current = true;
    setSaving(true);
    setError('');
    const attachmentTokens: string[] = [];
    let createStarted = false;
    try {
      for (const file of voice ? [voice, ...files] : files) {
        const { data } = await crmAPI.stageFollowUpAttachment(file);
        attachmentTokens.push(data.data.token);
      }
      createStarted = true;
      const response = await crmAPI.createFollowUp({
        mode: 'quick',
        customerId: form.customerId,
        potentialProjectId: form.potentialProjectId || null,
        communicationType: form.communicationType,
        workType: form.potentialProjectId ? null : form.workType || null,
        happenedAt: persianDateTimeToApiDate(form.happenedAt),
        summary: form.summary,
        outcome: form.outcome,
        hasNextAction: form.hasNextAction,
        noNextActionReason: form.hasNextAction ? null : form.noNextActionReason,
        nextAction: form.hasNextAction ? { instructions, dueAt, communicationType: form.nextCommunicationType || undefined } : null,
        attachmentTokens,
      });
      const savedProjectId = response.data.data.potentialProjectId;
      router.push(savedProjectId
        ? `/dashboard/crm/potential-projects/${encodeURIComponent(savedProjectId)}`
        : followUpsHref(form.customerId));
    } catch (failure) {
      const response = (failure as { response?: { status: number; data?: { error?: string } } }).response;
      const uncertain = createStarted && (!response || response.status >= 500);
      if (uncertain) setSubmissionUncertain(true);
      else await Promise.allSettled(attachmentTokens.map(token => crmAPI.discardFollowUpAttachment(token)));
      setError(response?.data?.error || (createStarted ? 'ثبت گزارش پیگیری انجام نشد.' : 'بارگذاری پیوست انجام نشد.'));
      submitLock.current = false;
      setSaving(false);
    }
  };

  return <ErpPage title="ثبت گزارش پیگیری" backHref={backHref}>
    <ErpGlassDropdowns>
      <form onSubmit={submit} className="mx-auto max-w-[850px] space-y-5">
        {submissionUncertain && <ErpInlineState kind="stale" title="نتیجه ثبت مشخص نیست. قبل از ارسال دوباره، تاریخچه را بررسی کنید." />}
        {error && <ErpInlineState kind="error" title={error} />}
        <fieldset disabled={saving || submissionUncertain} className="min-w-0 space-y-5">
          <ErpSection title="گزارش پیگیری">
            <div className="grid gap-4 md:grid-cols-2">
              <CrmCustomerPicker value={form.customerId} onChange={customerId =>
                setForm(previous => ({ ...previous, customerId, potentialProjectId: '' }))} />
              <ErpField label="نوع ارتباط" required>
                <ErpSearchableSelect value={form.communicationType} onChange={event => update('communicationType', event.target.value)}>
                  {CRM_COMMUNICATION_TYPES.map(type => <option key={type} value={type}>{type}</option>)}
                </ErpSearchableSelect>
              </ErpField>
              <ErpField label="یادداشت پیگیری" className="md:col-span-2">
                <ErpTextarea value={form.summary} maxLength={10_000} rows={3}
                  onChange={event => update('summary', event.target.value)} />
              </ErpField>
            </div>
            <div className="mt-4">
              <FollowUpDraftMedia voice={voice} onVoice={setVoice} files={files} onFiles={setFiles}
                onRecording={setRecording} disabled={saving || submissionUncertain} />
            </div>
          </ErpSection>

          <ErpSection title="اقدام بعدی">
            <div className="space-y-4">
              <ErpCheckbox label="اقدام بعدی ندارد" checked={!form.hasNextAction}
                onChange={event => update('hasNextAction', !event.target.checked)} />
              {form.hasNextAction && <div className="grid gap-4 md:grid-cols-2">
                <ErpField label="اقدام بعدی چیست؟" required>
                  <ErpTextarea value={form.nextInstructions || form.nextTitle} maxLength={10_000} rows={2}
                    onChange={event => setForm(previous => ({ ...previous, nextInstructions: event.target.value, nextTitle: '' }))} required />
                </ErpField>
                <ErpPersianDateField label="زمان اقدام بعدی" required showTime disablePastDates
                  value={form.nextDueAt} onChange={value => update('nextDueAt', value)} />
              </div>}
            </div>
          </ErpSection>

          <ErpDisclosure title={selectedProject ? `جزئیات پیگیری · ${selectedProject.title}` : 'جزئیات اختیاری'} density="compact">
            <div className="grid gap-4 md:grid-cols-2">
              <ErpField label="پروژه احتمالی">
                <ErpSearchableSelect value={form.potentialProjectId} disabled={!form.customerId}
                  loading={Boolean(form.customerId && !projectResults)}
                  onChange={event => update('potentialProjectId', event.target.value)}>
                  <option value="">پیگیری عمومی مخاطب</option>
                  {form.potentialProjectId && !selectedProject && <option value={form.potentialProjectId} disabled>پروژه انتخاب‌شده</option>}
                  {projects.map(project => <option key={project.id} value={project.id}>{project.title}</option>)}
                </ErpSearchableSelect>
              </ErpField>
              {form.potentialProjectId
                ? selectedProject && <ErpFieldView label="نوع کار پروژه" value={selectedProject.workType} appearance="row" />
                : <ErpField label="نوع کار/معامله">
                  <ErpSearchableSelect value={form.workType} onChange={event => update('workType', event.target.value)}>
                    <option value="">بدون نوع کار</option>
                    {CRM_WORK_TYPES.map(type => <option key={type} value={type}>{type}</option>)}
                  </ErpSearchableSelect>
                </ErpField>}
              <ErpPersianDateField label="زمان پیگیری" showTime disableFutureDates placeholder="اکنون"
                value={form.happenedAt} onChange={value => update('happenedAt', value)} />
              {projectResults?.failed && <ErpInlineState kind="error" title="پروژه‌ها بارگیری نشدند."
                action={{ label: 'تلاش دوباره', onClick: () => { setResults(undefined); setRetry(value => value + 1); } }} />}
            </div>
          </ErpDisclosure>
        </fieldset>

        <ErpDisclosure title="پیش‌نویس" density="compact">
          {(voice || files.length > 0) && <ErpInlineState kind="stale" title="پیش‌نویس نوشته‌ها را نگه می‌دارد. پیوست‌ها با ثبت گزارش ذخیره می‌شوند." />}
          <ModelDraftRecovery recovery={draftRecovery} empty={draftEmpty} />
        </ErpDisclosure>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <ErpButton label="انصراف" href={backHref} tone="neutral" variant="ghost" disabled={saving} />
          <ErpButton label={saving ? 'در حال ثبت…' : 'ذخیره گزارش'} type="submit" variant="solid"
            disabled={saving || recording || submissionUncertain} />
        </div>
      </form>
    </ErpGlassDropdowns>
  </ErpPage>;
}
