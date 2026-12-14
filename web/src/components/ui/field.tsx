/**
 * shadcn/ui Input, Textarea and Label, with FieldError and LiveStatus (frontend components): every
 * field has a visible label; an error is text linked with `aria-describedby`.
 */
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../../lib/utils.ts';

const control =
  'block w-full rounded-md border border-slate-400 bg-white px-3 py-2 text-sm text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-700 aria-invalid:border-red-700 dark:bg-slate-900 dark:text-slate-100';

export const Input = ({ className, ...props }: ComponentProps<'input'>) => (
  <input className={cn(control, className)} {...props} />
);

export const Textarea = ({ className, ...props }: ComponentProps<'textarea'>) => (
  <textarea className={cn(control, 'min-h-24', className)} {...props} />
);

export const Select = ({ className, ...props }: ComponentProps<'select'>) => (
  <select className={cn(control, className)} {...props} />
);

export const Label = ({ className, ...props }: ComponentProps<'label'>) => (
  <label className={cn('mb-1 block text-sm font-medium', className)} {...props} />
);

export function FieldError({ id, message }: { id: string; message?: string | undefined }) {
  if (!message) return null;
  return (
    <p id={id} className="mt-1 text-sm text-red-700 dark:text-red-300">
      {message}
    </p>
  );
}

/** A labelled field with its error; `children` gets the id and error props by render function. */
export function Field({
  id,
  label,
  error,
  hint,
  children,
}: {
  id: string;
  label: string;
  error?: string | undefined;
  hint?: ReactNode;
  children: (props: {
    id: string;
    'aria-invalid'?: true;
    'aria-describedby'?: string;
  }) => ReactNode;
}) {
  const described = [error ? `${id}-error` : '', hint ? `${id}-hint` : '']
    .filter(Boolean)
    .join(' ');
  return (
    <div className="mb-4">
      <Label htmlFor={id}>{label}</Label>
      {children({
        id,
        ...(error ? { 'aria-invalid': true as const } : {}),
        ...(described ? { 'aria-describedby': described } : {}),
      })}
      {hint ? (
        <p id={`${id}-hint`} className="mt-1 text-sm text-slate-600 dark:text-slate-300">
          {hint}
        </p>
      ) : null}
      <FieldError id={`${id}-error`} message={error} />
    </div>
  );
}

/** A polite live region for saves, results and checks. */
export const LiveStatus = ({ message, testId }: { message: string; testId?: string }) => (
  <p role="status" aria-live="polite" className="text-sm" data-testid={testId}>
    {message}
  </p>
);

/** A refusal or failure, in text, announced. */
export const ErrorText = ({ children, testId }: { children: ReactNode; testId?: string }) =>
  children ? (
    <p role="alert" className="text-sm text-red-700 dark:text-red-300" data-testid={testId}>
      {children}
    </p>
  ) : null;
