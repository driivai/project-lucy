import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { Markdown } from "@/components/Markdown";
import { readDoc } from "@/lib/docs";

export const metadata: Metadata = pageMetadata({
  path: "/docs/privacy",
  title: "What we keep, and for how long",
  description: "Every kind of data Project Lucy stores, where it lives, how long it is kept and how it is deleted. Personal information is redacted before posting.",
});

export default async function PrivacyDataPage() {
  const source = await readDoc("docs/privacy-data.md");
  return (
    <div className="mx-auto max-w-3xl px-4 py-10">
      <div className="border-b border-border pb-4">
      </div>
      <article className="mt-2">
        <Markdown source={source} />
      </article>
    </div>
  );
}
