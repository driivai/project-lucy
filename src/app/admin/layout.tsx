import { adminMetadata, callerIsAdmin } from "@/lib/adminAuth";
import { serverEnv } from "@/lib/env";
import { AdminNav } from "./_components/AdminNav";

// Access, in two layers:
// 1. proxy.ts (Next.js middleware) answers non-admins with the site's normal 404 before anything here renders.
// 2. Every admin PAGE calls requireAdminPage() (notFound() for non-admins) in case (1) is bypassed.
// The layout renders nothing of its own for non-admins (no nav, no metadata) and doesn't throw:
// notFound() thrown from a layout falls back to Next's bare error shell.
// Title + noindex for admins only (see adminMetadata).
export function generateMetadata() {
  return adminMetadata();
}
export const dynamic = "force-dynamic";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  if (!(await callerIsAdmin())) return <>{children}</>;
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-6 md:flex-row md:gap-8 md:py-8">
      <aside className="md:w-48 md:shrink-0">
        <p className="font-mono text-sm text-link">lucy:~# admin</p>
        <AdminNav showArena={serverEnv.arena.enabled} showRedTeam={serverEnv.redTeam.enabled} />
      </aside>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
