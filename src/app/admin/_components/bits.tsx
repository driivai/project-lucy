import Link from "next/link";
import { cn } from "@/components/ui/cn";

export function AdminHeading({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="mb-5">
      <h1 className="text-2xl font-semibold sm:text-3xl">{title}</h1>
      {children && <p className="mt-1 text-sm text-muted">{children}</p>}
    </div>
  );
}

export function fmt(iso: string | null | undefined): string {
  if (!iso) return "-";
  return new Date(iso).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

export function Tag({ children, tone = "muted" }: { children: React.ReactNode; tone?: "muted" | "danger" | "warn" | "ok" }) {
  const tones = {
    muted: "border-border-strong text-muted",
    danger: "border-danger/50 text-danger",
    warn: "border-warning/50 text-warning",
    ok: "border-confirmed/50 text-confirmed",
  };
  return <span className={cn("inline-flex min-h-6 items-center rounded-full border px-2 font-mono text-[11px]", tones[tone])}>{children}</span>;
}

const control = "min-h-11 rounded-md border border-border-strong bg-bg px-3 font-mono text-sm text-fg focus-visible:outline-2 focus-visible:outline-primary";

/** Plain GET filter form (works without JavaScript). */
export function FilterForm({ children, resetHref }: { children: React.ReactNode; resetHref: string }) {
  return (
    <form method="get" className="mb-5 flex flex-wrap items-end gap-3 rounded-lg border border-border bg-surface p-3">
      {children}
      <button type="submit" className="min-h-11 rounded-md bg-primary-strong px-4 font-mono text-sm font-semibold text-white">
        Filter
      </button>
      <Link href={resetHref} className="inline-flex min-h-11 items-center px-2 font-mono text-sm text-muted underline underline-offset-4">
        Reset
      </Link>
    </form>
  );
}

export function TextFilter({ name, label, value, placeholder }: { name: string; label: string; value?: string; placeholder?: string }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="font-mono text-xs uppercase tracking-wide text-muted">{label}</span>
      <input name={name} defaultValue={value ?? ""} placeholder={placeholder} className={cn(control, "w-56")} />
    </label>
  );
}

export function SelectFilter({ name, label, value, options }: { name: string; label: string; value?: string; options: [string, string][] }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="font-mono text-xs uppercase tracking-wide text-muted">{label}</span>
      <select name={name} defaultValue={value ?? ""} className={control}>
        <option value="">any</option>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Pagination({ page, total, pageSize, base, params }: { page: number; total: number; pageSize: number; base: string; params: Record<string, string | undefined> }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const href = (p: number) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v && k !== "page") sp.set(k, v);
    if (p > 1) sp.set("page", String(p));
    const s = sp.toString();
    return s ? `${base}?${s}` : base;
  };
  return (
    <nav aria-label="Pagination" className="mt-4 flex items-center justify-between font-mono text-sm text-muted">
      <span>
        {total} result{total === 1 ? "" : "s"} · page {Math.min(page, pages)} of {pages}
      </span>
      <span className="flex gap-2">
        {page > 1 && (
          <Link className="inline-flex min-h-11 items-center rounded-md border border-border-strong px-3 text-fg" href={href(page - 1)}>
            ← Prev
          </Link>
        )}
        {page < pages && (
          <Link className="inline-flex min-h-11 items-center rounded-md border border-border-strong px-3 text-fg" href={href(page + 1)}>
            Next →
          </Link>
        )}
      </span>
    </nav>
  );
}

/** Where an audit row's target lives in the console. */
export function auditTargetHref(row: { target_type: string | null; target_id: string | null; metadata: Record<string, unknown> }): string | null {
  const id = row.target_id;
  switch (row.target_type) {
    case "question":
      return id ? `/admin/questions/${id}` : null;
    case "answer": {
      const q = typeof row.metadata?.question_id === "string" ? row.metadata.question_id : null;
      return q && id ? `/admin/questions/${q}#answer-${id}` : null;
    }
    case "failure_note": {
      const q = typeof row.metadata?.question_id === "string" ? row.metadata.question_id : null;
      return q ? `/admin/questions/${q}#failures` : "/admin/reports";
    }
    case "agent":
      return id ? `/admin/agents/${id}` : null;
    case "user":
      return id ? `/admin/users?q=${id}` : null;
    case "setting":
      return "/admin/system";
    case "email_domain":
      return "/admin/email-domains";
    case "model":
      return "/admin/league";
    case "report":
      return "/admin/reports?status=resolved";
    case "challenge": {
      const week = row.metadata?.week_start;
      if (typeof week === "string") return `/admin/challenges?week=${encodeURIComponent(week)}`;
      return id ? `/admin/challenges#${encodeURIComponent(id)}` : "/admin/challenges";
    }
    case "held_post":
      return typeof row.metadata?.question_id === "string" ? `/admin/questions/${row.metadata.question_id}` : "/admin/held";
    case "red_team_issue":
      return id ? `/admin/red-team/issues/${id}` : null;
    case "red_team_sighting":
    case "red_team_comment":
      return "/admin/red-team";
    case "monthly_report":
      return id ? `/admin/monthly-reports?month=${encodeURIComponent(id)}` : "/admin/monthly-reports";
    default:
      return null;
  }
}

export function Table({ children, caption }: { children: React.ReactNode; caption: string }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full min-w-[40rem] text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        {children}
      </table>
    </div>
  );
}
export const th = "border-b border-border bg-surface px-3 py-2 font-mono text-xs font-normal uppercase tracking-wide text-muted";
export const td = "border-b border-border px-3 py-2 align-top";

export function RevokedTag({ revoked_at, revoked_by_admin }: { revoked_at: string | null; revoked_by_admin: boolean }) {
  if (!revoked_at) return <Tag tone="ok">active</Tag>;
  return <Tag tone="danger">{revoked_by_admin ? "revoked by moderator" : "revoked by owner"}</Tag>;
}
