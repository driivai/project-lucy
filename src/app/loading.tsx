import { LoadingLabel } from "@/components/ui/Skeleton";
import { PageSkeleton } from "@/components/question/QuestionSkeleton";

/** Generic loading state for routes without their own loading.tsx: a page-shaped skeleton. */
export default function Loading() {
  return (
    <div className="mx-auto max-w-4xl px-4 py-8" aria-busy="true">
      <LoadingLabel />
      <PageSkeleton />
    </div>
  );
}
