'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { FaFont, FaMicrophone, FaPaperclip } from 'react-icons/fa';
import {
  ErpButton, ErpCheckbox, ErpDisclosure, ErpField, ErpFieldView, ErpGlassDropdowns, ErpInput,
  ErpInlineState, ErpPage, ErpPersianDateField, ErpPressable, ErpSearchableSelect, ErpSection, ErpSegmentedControl, ErpTextarea,
} from '@/components/erp';
import { ModelDraftRecovery } from '@/components/ModelDraftRecovery';
import { CrmCustomerPicker } from '@/features/crm/customer-workflow/CrmCustomerPicker';
import { parseFollowUpDraft, type FollowUpDraft } from '@/features/crm/followUpDraft';
import { FollowUpDraftMedia } from '@/features/crm/FollowUpDraftMedia';
import { crmAPI } from '@/lib/api';
import { CRM_COMMUNICATION_TYPES, CRM_WORK_TYPES, crmPersonName, persianDateTimeToApiDate } from '@/lib/crmPipeline';
import { useModelDraftRecovery } from '@/lib/useModelDraftRecovery';

type ProjectOption = { id: string; customerId: string; title: string; workType: string };
type ProjectResults = { customerId: string; rows: ProjectOption[]; failed?: boolean };
type LinkedProject = { id: string; project?: ProjectOption & { customer: Parameters<typeof crmPersonName>[0] } };

const followUpsHref = (id: string | null) => `/dashboard/crm/follow-ups${id ? `?customerId=${encodeURIComponent(id)}` : ''}`;
const reportSections = [
  { key: 'text', label: 'متن', icon: FaFont },
  { key: 'voice', label: 'صدا', icon: FaMicrophone },
  { key: 'attachments', label: 'عکس یا ویدیو', icon: FaPaperclip },
] as const;
type ReportSection = typeof reportSections[number]['key'];

export default function CreateFollowUpPage() {
  const router = useRouter();
  const search = useSearchParams();
  const contactId = search.get('customerId');
  const projectId = search.get('projectId');
  const backHref = projectId ? `/dashboard/crm/potential-projects/${encodeURIComponent(projectId)}` : followUpsHref(contactId);
  const [results, setResults] = useState<ProjectResults>();
  const [linked, setLinked] = useState<LinkedProject>();
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [submissionUncertain, setSubmissionUncertain] = useState(false);
  const [error, setError] = useState('');
  const [recording, setRecording] = useState(false);
  const [voice, setVoice] = useState<File | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [openSections, setOpenSections] = useState<Partial<Record<ReportSection, boolean>>>({});
  const submitLock = useRef(false);
  const [form, setForm] = useState<FollowUpDraft>({
    mode: 'quick',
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
    if (projectId || !form.customerId) return;
    const controller = new AbortController();
    const customerId = form.customerId;
    crmAPI.getPotentialProjects({ customerId, limit: 100 }, controller.signal).then(({ data }) => {
      if (!controller.signal.aborted) setResults({ customerId, rows: data.data ?? [] });
    }).catch((failure: { response?: { status?: number } }) => {
      if (controller.signal.aborted) return;
      setResults({ customerId, rows: [], failed: failure.response?.status !== 403 });
    });
    return () => controller.abort();
  }, [form.customerId, projectId, retry]);

  useEffect(() => {
    if (!projectId) return;
    let active = true;
    crmAPI.getPotentialProject(projectId).then(({ data }) => {
      if (active) setLinked({ id: projectId, project: data.data?.project });
    }).catch(() => {
      if (active) setLinked({ id: projectId });
    });
    return () => { active = false; };
  }, [projectId, retry]);

  const projectResults = results?.customerId === form.customerId ? results : undefined;
  const projects = projectResults?.rows ?? [];
  const linkedResult = linked?.id === projectId ? linked : undefined;
  const linkedProject = linkedResult?.project;
  const selectedProject = linkedProject ?? projects.find(project => project.id === form.potentialProjectId);
  const selectedProjectId = projectId || form.potentialProjectId;
  const customerId = linkedProject?.customerId || form.customerId;
  const fullReport = form.mode === 'full';
  const visibleSections = {
    text: openSections.text ?? (fullReport || Boolean(form.summary.trim())),
    voice: Boolean(openSections.voice),
    attachments: Boolean(openSections.attachments),
  };
  const workType = selectedProjectId ? selectedProject?.workType : form.workType;
  const retryProjects = () => { setResults(undefined); setLinked(undefined); setRetry(value => value + 1); };

  const update = <Key extends keyof FollowUpDraft>(key: Key, value: FollowUpDraft[Key]) =>
    setForm(previous => ({ ...previous, [key]: value }));

  const details = <div className="grid gap-4 md:grid-cols-2">
    {projectId ? <ErpFieldView label="پروژه احتمالی" value={linkedProject?.title} appearance="row" />
      : <ErpField label="پروژه احتمالی">
        <ErpSearchableSelect aria-label="پروژه احتمالی" value={form.potentialProjectId} disabled={!form.customerId}
          loading={Boolean(form.customerId && !projectResults)}
          onChange={event => update('potentialProjectId', event.target.value)}>
          <option value="">پیگیری عمومی مخاطب</option>
          {form.potentialProjectId && !selectedProject && <option value={form.potentialProjectId} disabled>پروژه انتخاب‌شده</option>}
          {projects.map(project => <option key={project.id} value={project.id}>{project.title}</option>)}
        </ErpSearchableSelect>
      </ErpField>}
    {selectedProjectId
      ? selectedProject && <ErpFieldView label="نوع کار پروژه" value={selectedProject.workType} appearance="row" />
      : <ErpField label="نوع کار/معامله" required={fullReport}>
        <ErpSearchableSelect aria-label="نوع کار/معامله" value={form.workType} required={fullReport}
          onChange={event => update('workType', event.target.value)}>
          <option value="">{fullReport ? 'انتخاب نوع کار' : 'بدون نوع کار'}</option>
          {CRM_WORK_TYPES.map(type => <option key={type} value={type}>{type}</option>)}
        </ErpSearchableSelect>
      </ErpField>}
    <ErpPersianDateField label="زمان پیگیری" showTime disableFutureDates placeholder="اکنون"
      value={form.happenedAt} onChange={value => update('happenedAt', value)} />
    {projectResults?.failed && <ErpInlineState kind="error" title="پروژه‌ها بارگیری نشدند."
      action={{ label: 'تلاش دوباره', onClick: retryProjects }} />}
  </div>;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submissionUncertain || recording || submitLock.current || (projectId && !linkedProject)) return;
    if (!customerId || !form.communicationType || (!fullReport && !form.summary.trim() && !voice)) {
      setError('مخاطب، نوع ارتباط و یک یادداشت یا خلاصه صوتی را وارد کنید.');
      return;
    }
    const happenedAt = persianDateTimeToApiDate(form.happenedAt);
    if (fullReport && (!workType || !form.summary.trim() || !form.outcome.trim())) {
      if (!form.summary.trim() || !form.outcome.trim()) setOpenSections(previous => ({ ...previous, text: true }));
      setError('برای گزارش کامل، نوع کار، یادداشت و نتیجه پیگیری را وارد کنید.');
      return;
    }
    const instructions = form.nextInstructions.trim() || (fullReport ? '' : form.nextTitle.trim());
    const dueAt = persianDateTimeToApiDate(form.nextDueAt);
    if (form.hasNextAction && (!instructions || !dueAt || (fullReport && (!form.nextTitle.trim() || !form.nextCommunicationType)))) {
      setError(fullReport ? 'عنوان، نوع ارتباط، دستور کار و زمان اقدام بعدی را مشخص کنید.' : 'اقدام بعدی و زمان انجام آن را مشخص کنید.');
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
        ...(fullReport ? {} : { mode: 'quick' }),
        customerId,
        potentialProjectId: selectedProjectId || null,
        communicationType: form.communicationType,
        workType: workType || null,
        happenedAt: fullReport ? happenedAt || new Date().toISOString() : happenedAt,
        summary: form.summary,
        outcome: form.outcome,
        hasNextAction: form.hasNextAction,
        noNextActionReason: form.hasNextAction ? null : form.noNextActionReason,
        nextAction: form.hasNextAction ? {
          ...(fullReport && { title: form.nextTitle.trim(), workType }),
          instructions, dueAt, communicationType: form.nextCommunicationType || undefined,
        } : null,
        attachmentTokens,
      });
      const savedProjectId = response.data.data.potentialProjectId;
      router.push(savedProjectId
        ? `/dashboard/crm/potential-projects/${encodeURIComponent(savedProjectId)}`
        : followUpsHref(customerId));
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
          <ErpSegmentedControl value={form.mode}
            options={[{ value: 'quick', label: 'گزارش سریع' }, { value: 'full', label: 'گزارش کامل' }]}
            onChange={mode => {
              update('mode', mode);
              if (mode === 'full') setOpenSections(previous => ({ ...previous, text: true }));
            }} />
          <ErpSection title="گزارش پیگیری">
            <div className="grid gap-4 md:grid-cols-2">
              {projectId ? <ErpFieldView label="مخاطب پروژه" value={linkedProject
                ? crmPersonName(linkedProject.customer) : linkedResult ? '—' : 'در حال دریافت پروژه…'} appearance="row" />
                : <CrmCustomerPicker value={form.customerId} purpose="follow-up" onChange={customerId =>
                  setForm(previous => ({ ...previous, customerId, potentialProjectId: '' }))} />}
              <ErpField label="نوع ارتباط" required>
                <ErpSearchableSelect aria-label="نوع ارتباط" value={form.communicationType}
                  onChange={event => update('communicationType', event.target.value)}>
                  {CRM_COMMUNICATION_TYPES.map(type => <option key={type} value={type}>{type}</option>)}
                </ErpSearchableSelect>
              </ErpField>
            </div>
            <div className="mt-4 space-y-4">
              <div role="group" aria-label="روش ثبت پیگیری" className="flex flex-wrap gap-2">
                {reportSections.map(({ key, label, icon: Icon }) => (
                  <ErpPressable key={key} aria-label={label} title={label} aria-pressed={visibleSections[key]}
                    aria-controls={`follow-up-report-${key}`} disabled={key === 'voice' && recording}
                    tone={visibleSections[key] ? 'primary' : 'neutral'}
                    variant={visibleSections[key] ? 'solid' : 'outline'}
                    className="inline-flex h-11 w-11 items-center justify-center"
                    onClick={() => setOpenSections(previous => ({ ...previous, [key]: !visibleSections[key] }))}>
                    <Icon aria-hidden="true" className="h-4 w-4" />
                  </ErpPressable>
                ))}
              </div>
              <div id="follow-up-report-text" hidden={!visibleSections.text}>
                {visibleSections.text && <div className="space-y-4">
                  <ErpField label="یادداشت پیگیری" required={fullReport}>
                    <ErpTextarea value={form.summary} maxLength={10_000} rows={3} required={fullReport}
                      onChange={event => update('summary', event.target.value)} />
                  </ErpField>
                  {fullReport && <ErpField label="نتیجه پیگیری" required>
                    <ErpTextarea value={form.outcome} maxLength={10_000} rows={2} required
                      onChange={event => update('outcome', event.target.value)} />
                  </ErpField>}
                </div>}
              </div>
              <FollowUpDraftMedia voice={voice} onVoice={setVoice} files={files} onFiles={setFiles}
                showVoice={visibleSections.voice} showAttachments={visibleSections.attachments}
                onRecording={setRecording} disabled={saving || submissionUncertain} />
            </div>
          </ErpSection>

          <ErpSection title="اقدام بعدی">
            <div className="space-y-4">
              <ErpCheckbox label="اقدام بعدی ندارد" checked={!form.hasNextAction}
                onChange={event => update('hasNextAction', !event.target.checked)} />
              {form.hasNextAction && <div className="grid gap-4 md:grid-cols-2">
                {fullReport && <>
                  <ErpField label="عنوان اقدام بعدی" required>
                    <ErpInput value={form.nextTitle} maxLength={180} required onChange={event => update('nextTitle', event.target.value)} />
                  </ErpField>
                  <ErpField label="نوع ارتباط بعدی" required>
                    <ErpSearchableSelect aria-label="نوع ارتباط بعدی" value={form.nextCommunicationType} required
                      onChange={event => update('nextCommunicationType', event.target.value)}>
                      <option value="">انتخاب نوع ارتباط</option>
                      {CRM_COMMUNICATION_TYPES.map(type => <option key={type} value={type}>{type}</option>)}
                    </ErpSearchableSelect>
                  </ErpField>
                </>}
                <ErpField label={fullReport ? 'دستور کار اقدام بعدی' : 'اقدام بعدی چیست؟'} required>
                  <ErpTextarea value={form.nextInstructions} maxLength={10_000} rows={2}
                    onChange={event => update('nextInstructions', event.target.value)} required />
                </ErpField>
                <ErpPersianDateField label="زمان اقدام بعدی" required showTime disablePastDates
                  value={form.nextDueAt} onChange={value => update('nextDueAt', value)} />
              </div>}
              {fullReport && !form.hasNextAction && <ErpField label="دلیل نداشتن اقدام بعدی">
                <ErpTextarea value={form.noNextActionReason} maxLength={10_000} rows={2}
                  onChange={event => update('noNextActionReason', event.target.value)} />
              </ErpField>}
            </div>
          </ErpSection>

          {linkedResult && !linkedProject && <ErpInlineState kind="error" title="پروژه برای ثبت پیگیری در دسترس نیست."
            action={{ label: 'تلاش دوباره', onClick: retryProjects }} />}
          {fullReport ? <ErpSection title="جزئیات پیگیری">{details}</ErpSection>
            : <ErpDisclosure title={selectedProject ? `جزئیات پیگیری · ${selectedProject.title}` : 'جزئیات اختیاری'}
              density="compact">{details}</ErpDisclosure>}
        </fieldset>

        <ErpDisclosure title="پیش‌نویس" density="compact">
          {(voice || files.length > 0) && <ErpInlineState kind="stale" title="پیش‌نویس نوشته‌ها را نگه می‌دارد. پیوست‌ها با ثبت گزارش ذخیره می‌شوند." />}
          <ModelDraftRecovery recovery={draftRecovery} empty={draftEmpty} />
        </ErpDisclosure>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <ErpButton label="انصراف" href={backHref} tone="neutral" variant="ghost" disabled={saving} />
          <ErpButton label={saving ? 'در حال ثبت…' : 'ذخیره گزارش'} type="submit" variant="solid"
            disabled={saving || recording || submissionUncertain || Boolean(projectId && !linkedProject)} />
        </div>
      </form>
    </ErpGlassDropdowns>
  </ErpPage>;
}
