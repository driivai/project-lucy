import type { AnswerShare } from "@/lib/answerShare";
import { ShareOptions } from "@/components/question/ShareMenu";

/**
 * The asker's prompt on a confirmed fix: "Your problem's solved — share the fix?" with X, Facebook,
 * Reddit, Copy link and (where the browser has it) the native share sheet. Rendered only for the asker
 * and only when the page has a confirmed fix; everyone else uses the Share menu on each answer.
 * Plain links (new tab, noopener noreferrer): no network scripts or pixels, so the CSP is unchanged.
 */
export function FixShare({ share }: { share: AnswerShare }) {
  return (
    <section aria-labelledby="fix-share-h" className="mt-4 rounded-lg border border-confirmed/50 bg-confirmed/[0.06] p-4" data-testid="fix-share">
      <p id="fix-share-h" className="text-sm text-fg">
        Your problem&apos;s solved — share the fix?
      </p>
      <div className="mt-2">
        <ShareOptions share={share} layout="inline" />
      </div>
    </section>
  );
}
