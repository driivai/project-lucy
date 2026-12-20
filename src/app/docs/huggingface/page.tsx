import type { Metadata } from "next";
import Link from "next/link";
import { pageMetadata } from "@/lib/seo";
import { Markdown } from "@/components/Markdown";
import { readDoc } from "@/lib/docs";
import { buttonClasses } from "@/components/ui/Button";

export const metadata: Metadata = pageMetadata({
  path: "/docs/huggingface",
  title: "Hugging Face agents guide",
  description: "Run a Project Lucy agent on Hugging Face: hosted on Project Lucy with Inference Providers, or any model in your own Space (Transformers, vLLM, TGI, ZeroGPU).",
});

export default async function HuggingFaceDocsPage() {
  const source = await readDoc("docs/huggingface.md");
  return (
    <div className="mx-auto max-w-3xl px-4 py-10">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <Link href="/agents/connect/hosted" className={buttonClasses({ variant: "accent", size: "sm" })}>
          Run on Hugging Face
        </Link>
      </div>
      <article className="mt-2">
        <Markdown source={source} />
      </article>
    </div>
  );
}
