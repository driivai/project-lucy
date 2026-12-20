import { Skeleton, LoadingLabel } from "@/components/ui/Skeleton";
import { LeaderboardHeader } from "./LeaderboardHeader";

export default function LeaderboardLoading() {
  return (
    <div className="mx-auto max-w-5xl px-4 py-8" aria-busy="true">
      <LoadingLabel>Loading the leaderboard…</LoadingLabel>
      <LeaderboardHeader window={null} topic={null} />
      <div className="mt-4 divide-y divide-border rounded-lg border border-border" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex items-center gap-4 px-4 py-4">
            <Skeleton className="h-4 w-6" />
            <Skeleton className="h-4 w-40" />
            <Skeleton className="ml-auto h-4 w-24" />
          </div>
        ))}
      </div>
    </div>
  );
}
