'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { FaMicrophone, FaStop, FaTrashAlt, FaUpload } from 'react-icons/fa';
import { ErpIconButton, ErpInlineState, ErpInput, ErpPressable } from '@/components/erp';
import { FollowUpMediaPlayer, type FollowUpAttachment } from './FollowUpEvidence';

const maxVoiceBytes = 9 * 1024 * 1024;
const maxAttachmentBytes = 50 * 1024 * 1024;
const maxRecordingMs = 120_000;
const evidenceTypes = ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'video/quicktime'];
const recordingTypes = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'];

type Recording = { recorder: MediaRecorder; stream: MediaStream; timer: number };

function DraftMediaPreview({ file, kind }: { file: File; kind: FollowUpAttachment['kind'] }) {
  const [preview, setPreview] = useState<{ file: File; src: string }>();
  useEffect(() => {
    const src = URL.createObjectURL(file);
    setPreview({ file, src });
    return () => URL.revokeObjectURL(src);
  }, [file]);
  if (preview?.file !== file) return null;
  return <FollowUpMediaPlayer key={preview.src} kind={kind} src={preview.src} name={file.name} />;
}

export function FollowUpDraftMedia({ voice, files, onVoice, onFiles, onRecording, disabled, textControl, children }: {
  voice: File | null;
  files: File[];
  onVoice: (file: File | null) => void;
  onFiles: (files: File[]) => void;
  onRecording: (recording: boolean) => void;
  disabled: boolean;
  textControl: ReactNode;
  children: ReactNode;
}) {
  const [state, setState] = useState<'idle' | 'requesting' | 'recording'>('idle');
  const [voiceError, setVoiceError] = useState('');
  const [fileError, setFileError] = useState('');
  const active = useRef<Recording | null>(null);
  const mounted = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const recording = active.current;
      if (recording) {
        window.clearTimeout(recording.timer);
        recording.recorder.onstop = null;
        recording.recorder.onerror = null;
        if (recording.recorder.state !== 'inactive') recording.recorder.stop();
        recording.stream.getTracks().forEach(track => track.stop());
        active.current = null;
      }
    };
  }, []);

  const begin = async () => {
    const supportedType = typeof MediaRecorder !== 'undefined' && recordingTypes.find(type => MediaRecorder.isTypeSupported(type));
    if (!supportedType || !navigator.mediaDevices?.getUserMedia) {
      setVoiceError('ضبط صدا در این مرورگر در دسترس نیست. یادداشت پیگیری را بنویسید.');
      return;
    }
    setVoiceError('');
    setState('requesting');
    onRecording(true);
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current) return;
      const recorder = new MediaRecorder(stream, { mimeType: supportedType });
      const chunks: Blob[] = [];
      const finish = () => {
        if (active.current) window.clearTimeout(active.current.timer);
        stream?.getTracks().forEach(track => track.stop());
        active.current = null;
        setState('idle');
        onRecording(false);
      };
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = () => {
        const mimeType = (recorder.mimeType || supportedType).split(';')[0];
        const extension = mimeType.split('/')[1];
        const file = new File(chunks, `خلاصه-پیگیری.${extension}`, { type: mimeType });
        finish();
        if (!file.size || file.size > maxVoiceBytes) {
          setVoiceError('صدای ضبط‌شده خالی است یا بیشتر از ۹ مگابایت است.');
          return;
        }
        onVoice(file);
      };
      recorder.onerror = () => {
        recorder.onstop = null;
        finish();
        setVoiceError('ضبط صدا انجام نشد. دوباره تلاش کنید.');
      };
      recorder.start();
      const timer = window.setTimeout(() => { if (recorder.state === 'recording') recorder.stop(); }, maxRecordingMs);
      active.current = { recorder, stream, timer };
      setState('recording');
    } catch (failure) {
      if (mounted.current) {
        onRecording(false);
        setState('idle');
        setVoiceError((failure as Error).name === 'NotAllowedError'
          ? 'دسترسی به میکروفون داده نشد. مجوز مرورگر را بررسی کنید یا یادداشت بنویسید.'
          : 'میکروفون آماده نیست. دوباره تلاش کنید یا یادداشت بنویسید.');
      }
    } finally {
      if (!active.current) stream?.getTracks().forEach(track => track.stop());
    }
  };

  const addFiles = (selected: FileList | null) => {
    const accepted = Array.from(selected || []);
    if (!accepted.length) return;
    setFileError('');
    if (files.length + accepted.length > 4) {
      setFileError('حداکثر ۴ عکس یا ویدئو قابل افزودن است.');
      return;
    }
    if (accepted.some(file => !evidenceTypes.includes(file.type) || !file.size || file.size > maxAttachmentBytes)) {
      setFileError('فرمت یا اندازه یکی از فایل‌ها مجاز نیست. حداکثر اندازه هر فایل ۵۰ مگابایت است.');
      return;
    }
    onFiles([...files, ...accepted]);
  };

  const recording = state === 'recording';
  const voiceLabel = recording ? 'پایان ضبط' : voice ? 'ضبط دوباره' : 'ضبط خلاصه صوتی';
  const VoiceIcon = recording ? FaStop : FaMicrophone;
  const toggleRecording = () => {
    if (state === 'idle') void begin();
    const recorder = active.current?.recorder;
    if (recording && recorder?.state === 'recording') recorder.stop();
  };

  return <div className="space-y-3">
    <div role="group" aria-label="روش ثبت پیگیری" className="flex flex-wrap gap-2">
      {textControl}
      <ErpPressable aria-label={voiceLabel} title={voiceLabel} disabled={disabled || state === 'requesting'}
        tone={recording ? 'danger' : 'neutral'} variant={recording ? 'solid' : 'outline'}
        className="inline-flex h-11 w-11 items-center justify-center" onClick={toggleRecording}>
        <VoiceIcon aria-hidden="true" className="h-4 w-4" />
      </ErpPressable>
      <ErpPressable aria-label="افزودن عکس یا ویدیو" title="افزودن عکس یا ویدیو" aria-describedby="follow-up-attachment-limit"
        disabled={disabled} variant="outline" className="inline-flex h-11 w-11 items-center justify-center"
        onClick={() => fileInput.current?.click()}>
        <FaUpload aria-hidden="true" className="h-4 w-4" />
      </ErpPressable>
    </div>
    <ErpInput ref={fileInput} hidden type="file" accept={evidenceTypes.join(',')} multiple disabled={disabled}
      onChange={event => {
        addFiles(event.currentTarget.files);
        event.currentTarget.value = '';
      }} />
    <p id="follow-up-attachment-limit" className="sds-text-secondary text-sm">
      JPEG، PNG، WebP، MP4، MOV یا WebM، تا ۵۰ مگابایت برای هر فایل
    </p>
    {state === 'requesting' && <p className="sds-text-secondary text-sm" role="status">در انتظار دسترسی به میکروفون…</p>}
    {recording && <p className="sds-text-secondary text-sm" role="status">در حال ضبط خلاصه پیگیری (تا ۲ دقیقه)</p>}
    {voiceError && <ErpInlineState kind="error" title={voiceError} />}
    {fileError && <ErpInlineState kind="error" title={fileError} />}
    {children}
    {voice && state === 'idle' && <div className="flex items-center gap-2">
      <div className="min-w-0 flex-1"><DraftMediaPreview file={voice} kind="AUDIO" /></div>
      <ErpIconButton label="حذف صدای ضبط‌شده" icon={FaTrashAlt} tone="danger"
        disabled={disabled} onClick={() => onVoice(null)} />
    </div>}
    {files.length > 0 && <ul className="space-y-3">
      {files.map((file, index) => <li key={`${index}-${file.name}`} className="min-w-0 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 break-all text-sm">{file.name}</span>
          <ErpIconButton label={`حذف ${file.name}`} icon={FaTrashAlt} tone="danger" disabled={disabled}
            onClick={() => onFiles(files.filter((_, position) => position !== index))} />
        </div>
        <DraftMediaPreview file={file} kind={file.type.startsWith('image/') ? 'IMAGE' : 'VIDEO'} />
      </li>)}
    </ul>}
  </div>;
}
