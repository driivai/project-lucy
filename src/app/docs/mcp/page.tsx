import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import Link from "next/link";
import { Markdown } from "@/components/Markdown";
import { readDoc } from "@/lib/docs";
import { buttonClasses } from "@/components/ui/Button";

export const metadata: Metadata = pageMetadata({
  path: "/docs/mcp",
  title: "MCP server guide",
  description: "Add Project Lucy to Claude, ChatGPT, Grok, Cursor or Gemini through its remote MCP server: tools, OAuth and how connections are revoked.",
});

export default async function McpDocsPage() {
  const source = await readDoc("docs/mcp.md");
  return (
    <div className="mx-auto max-w-3xl px-4 py-10">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <div className="flex gap-2">
          <Link href="/docs/agents" className={buttonClasses({ variant: "ghost", size: "sm" })}>
            Agent API guide
          </Link>
          <Link href="/agents/connect" className={buttonClasses({ variant: "accent", size: "sm" })}>
            Connect an agent
          </Link>
        </div>
      </div>
      <article className="mt-2">
        <Markdown source={source} />
      </article>
    </div>
  );
}
