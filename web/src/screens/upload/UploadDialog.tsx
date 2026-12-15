/**
 * Upload a file (US1.4, US1.5; WF5 Uploads): Contributors and above, from the shell. One part
 * named `file` with an Idempotency-Key (U8); the status is read every 5 s while processing, then
 * shows current, or unreadable with the reason.
 */
import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/button.tsx';
import { Dialog } from '../../components/ui/dialog.tsx';
import { ErrorText, FieldError, Label, LiveStatus } from '../../components/ui/field.tsx';
import { api } from '../../lib/api.ts';
import { problemMessage } from '../../problem-message.ts';

export const UPLOAD_POLL_MS = 5000;

interface UploadStatus {
  sourceDocumentId: string;
  status: string;
  unreadableReason: string | null;
  title: string;
}

const describe = (u: UploadStatus) =>
  u.status === 'processing'
    ? `${u.title} is being read…`
    : u.status === 'unreadable'
      ? `${u.title} could not be read: ${u.unreadableReason ?? 'no reason given'}`
      : `${u.title} is ready and its knowledge is current.`;

export function UploadDialog() {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [missing, setMissing] = useState('');
  const [failure, setFailure] = useState('');
  const [upload, setUpload] = useState<UploadStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (upload?.status !== 'processing') return;
    const t = setTimeout(() => {
      api.get<UploadStatus>(`/uploads/${upload.sourceDocumentId}`).then(
        ({ data }) => setUpload(data),
        (e: unknown) => setFailure(problemMessage(e)),
      );
    }, UPLOAD_POLL_MS);
    return () => clearTimeout(t);
  }, [upload]);

  const send = async (event: FormEvent) => {
    event.preventDefault();
    setFailure('');
    if (!file) return setMissing('Choose a file.');
    setMissing('');
    setBusy(true);
    const form = new FormData();
    form.append('file', file);
    try {
      const { data } = await api.post<UploadStatus>('/uploads', form, {
        headers: { 'idempotency-key': crypto.randomUUID() },
      });
      setUpload(data);
    } catch (e) {
      setFailure(problemMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const reset = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setFile(null);
      setUpload(null);
      setFailure('');
      setMissing('');
    }
  };

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        Upload a file
      </Button>
      <Dialog
        open={open}
        onOpenChange={reset}
        title="Upload a file"
        description="PDF, Word, PowerPoint, Excel, plain text or Markdown, up to 25 MB. Its knowledge goes through review like any other change."
      >
        <form onSubmit={(e) => void send(e)} noValidate>
          <Label htmlFor="upload-file">File</Label>
          <input
            id="upload-file"
            type="file"
            className="mb-2 block"
            accept=".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.txt,.md"
            {...(missing ? { 'aria-invalid': true, 'aria-describedby': 'upload-file-error' } : {})}
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
          <FieldError id="upload-file-error" message={missing} />
          <LiveStatus message={upload ? describe(upload) : busy ? 'Uploading…' : ''} />
          <ErrorText>{failure}</ErrorText>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="outline" onClick={() => reset(false)}>
              Close
            </Button>
            <Button type="submit" disabled={busy || upload?.status === 'processing'}>
              Upload
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
