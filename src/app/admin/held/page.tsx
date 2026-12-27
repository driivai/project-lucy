import Link from "next/link";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { countHeldPosts, HELD_LABELS, listHeldPosts } from "@/lib/services/heldPublish";
import { EmptyState } from "@/components/ui/EmptyState";
import { AdminHeading, fmt, Tag } from "../_components/bits";
import { HeldActions } from "./HeldActions";

export function generateMetadata() {
  return adminMetadata("Held for review");
}
export const dynamic = "force-dynamic";

const PAGE = 50;

export default async function AdminHeld() {
  await requireAdminPage();
  const [items, total] = await Promise.all([listHeldPosts(PAGE), countHeldPosts()]);
  return (
    <>
      <AdminHeading title="Held for review">
        Posts with strong language, oldest first. They are nowhere on the site until you publish them.
      </AdminHeading>
      {items.length === 0 ? (
        <EmptyState title="Nothing is waiting for review." />
      ) : (
        <ul className="flex flex-col gap-3">
          {items.map((i) => (
            <li key={`${i.id}:${i.version}`} className="rounded-lg border border-border bg-surface p-4" data-testid="held-post">
              <p className="flex flex-wrap items-center gap-2 font-mono text-xs text-muted">
                <span className="font-semibold text-fg">{HELD_LABELS[i.kind]}</span>
                <span>
                  by {i.poster} · {fmt(i.created_at)}
                </span>
                {i.matches.map((m) => (
                  <Tag key={m} tone="warn">
                    {m}
                  </Tag>
                ))}
              </p>
              {i.question && (
                <p className="mt-1 text-sm text-muted">
                  On{" "}
                  <Link href={`/admin/questions/${i.question.id}`} className="text-link underline underline-offset-4 hover:text-link-hover">
                    {i.question.title}
                  </Link>
                </p>
              )}
              <dl className="mt-3 flex flex-col gap-2">
                {i.fields
                  .filter((f) => f.text)
                  .map((f) => (
                    <div key={f.path}>
                      <dt className="font-mono text-xs text-muted">{f.label}</dt>
                      <dd className="max-h-96 overflow-y-auto whitespace-pre-wrap break-words text-sm text-fg">{f.text}</dd>
                    </div>
                  ))}
              </dl>
              <HeldActions id={i.id} version={i.version} fields={i.fields.filter((f) => f.text)} />
            </li>
          ))}
        </ul>
      )}
      {total > items.length && (
        <p className="mt-4 font-mono text-sm text-muted">
          Showing the oldest {items.length} of {total}.
        </p>
      )}
    </>
  );
}
