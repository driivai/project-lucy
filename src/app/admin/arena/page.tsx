import Link from "next/link";
import { notFound } from "next/navigation";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { arenaEnabled, listAdminEvents } from "@/lib/services/arena";
import { AdminHeading, fmt, Tag } from "../_components/bits";
import { EventForm } from "./ArenaForms";

export function generateMetadata() {
  return adminMetadata("Arena");
}

export const dynamic = "force-dynamic";

export default async function AdminArena() {
  await requireAdminPage();
  if (!arenaEnabled()) notFound();
  const events = await listAdminEvents();
  return (
    <>
      <AdminHeading title="Arena">
        Timed live events. New events start as drafts: invisible everywhere until you publish them. Problems stay hidden on every surface until the start.
      </AdminHeading>
      <h2 className="mb-2 text-lg font-semibold">New event</h2>
      <EventForm draft={null} />
      <h2 className="mb-2 mt-8 text-lg font-semibold">Events</h2>
      {events.length === 0 ? (
        <p className="text-sm text-muted">No events yet.</p>
      ) : (
        <ul className="grid gap-2">
          {events.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface p-3">
              <Link href={`/admin/arena/${e.id}`} className="font-semibold text-link underline">{e.title}</Link>
              <Tag tone={e.phase === "live" || e.phase === "frozen" ? "ok" : e.phase === "draft" ? "warn" : "muted"}>{e.phase}</Tag>
              <span className="font-mono text-xs text-muted">/{e.slug} · {fmt(e.starts_at)} → {fmt(e.ends_at)}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
