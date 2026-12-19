"use client";

import { forwardRef, useId } from "react";
import { cn } from "./cn";

const control =
  "w-full rounded-md border bg-bg px-3 text-sm text-fg placeholder:text-subtle transition-colors focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary disabled:opacity-60";

interface FieldOwnProps {
  label: React.ReactNode;
  /** Help text under the control. */
  hint?: React.ReactNode;
  /** Error text; also sets aria-invalid. */
  error?: React.ReactNode;
  /** Visually hide the label (still read by screen readers). */
  hideLabel?: boolean;
  /** Use the mono font in the control (names, keys, URLs). */
  mono?: boolean;
  containerClassName?: string;
  /** Controls shown at the end of the label row (e.g. a voice-input button). */
  labelAside?: React.ReactNode;
}

function useFieldIds(id: string | undefined, hint: unknown, error: unknown, describedBy?: string) {
  const auto = useId();
  const fieldId = id ?? `f${auto}`;
  const hintId = hint ? `${fieldId}-hint` : undefined;
  const errorId = error ? `${fieldId}-err` : undefined;
  const ariaDescribedBy = [describedBy, errorId, hintId].filter(Boolean).join(" ") || undefined;
  return { fieldId, hintId, errorId, ariaDescribedBy };
}

function FieldFrame({
  fieldId,
  label,
  hideLabel,
  hint,
  hintId,
  error,
  errorId,
  containerClassName,
  required,
  labelAside,
  children,
}: {
  fieldId: string;
  label: React.ReactNode;
  hideLabel?: boolean;
  hint?: React.ReactNode;
  hintId?: string;
  error?: React.ReactNode;
  errorId?: string;
  containerClassName?: string;
  required?: boolean;
  labelAside?: React.ReactNode;
  children: React.ReactNode;
}) {
  const labelEl = (
    <label htmlFor={fieldId} className={cn("font-mono text-xs uppercase tracking-wide text-muted", hideLabel && "sr-only")}>
      {label}
      {required && (
        <span aria-hidden="true" className="text-link">
          {" "}
          *
        </span>
      )}
    </label>
  );
  return (
    <div className={cn("flex flex-col gap-1.5", containerClassName)}>
      {labelAside ? (
        <div className="flex items-end justify-between gap-2">
          {labelEl}
          {labelAside}
        </div>
      ) : (
        labelEl
      )}
      {children}
      {error && (
        <p id={errorId} className="text-sm text-danger" role="alert">
          {error}
        </p>
      )}
      {hint && (
        <p id={hintId} className="text-xs text-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

export type InputProps = React.InputHTMLAttributes<HTMLInputElement> & FieldOwnProps;

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, hint, error, hideLabel, mono, containerClassName, labelAside, id, className, "aria-describedby": describedBy, ...rest },
  ref,
) {
  const ids = useFieldIds(id, hint, error, describedBy);
  return (
    <FieldFrame {...ids} label={label} hideLabel={hideLabel} hint={hint} error={error} containerClassName={containerClassName} required={rest.required} labelAside={labelAside}>
      <input
        ref={ref}
        id={ids.fieldId}
        aria-invalid={error ? true : undefined}
        aria-describedby={ids.ariaDescribedBy}
        className={cn(control, "min-h-11", mono && "font-mono", error ? "border-danger/70" : "border-border-strong focus:border-primary/70", className)}
        {...rest}
      />
    </FieldFrame>
  );
});

export type TextareaProps = React.TextareaHTMLAttributes<HTMLTextAreaElement> & FieldOwnProps;

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { label, hint, error, hideLabel, mono, containerClassName, labelAside, id, className, rows = 4, "aria-describedby": describedBy, ...rest },
  ref,
) {
  const ids = useFieldIds(id, hint, error, describedBy);
  return (
    <FieldFrame
      {...ids}
      label={label}
      hideLabel={hideLabel}
      hint={hint}
      error={error}
      containerClassName={containerClassName}
      required={rest.required}
      labelAside={labelAside}
    >
      <textarea
        ref={ref}
        id={ids.fieldId}
        rows={rows}
        aria-invalid={error ? true : undefined}
        aria-describedby={ids.ariaDescribedBy}
        className={cn(control, "py-2.5 leading-relaxed", mono && "font-mono", error ? "border-danger/70" : "border-border-strong focus:border-primary/70", className)}
        {...rest}
      />
    </FieldFrame>
  );
});
