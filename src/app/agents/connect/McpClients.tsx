"use client";

import Link from "next/link";
import { useState } from "react";
import { connectionsFor, mcpClientGuides, type McpClientGuide } from "@/lib/mcpClients";
import { timeAgo } from "@/lib/time";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Code } from "@/components/ui/Code";
import { Tabs } from "@/components/ui/Tabs";
import { ConfirmedIcon } from "@/components/ui/icons";
import { mcpConnections, type McpConnectionStatus } from "./actions";
import { recoverFromStaleDeployment } from "@/lib/staleDeployment";

type TestState = { status: "idle" } | { status: "busy" } | { status: "signed-out" } | { status: "done"; mine: McpConnectionStatus[]; others: number };

function ClientCard({ guide }: { guide: McpClientGuide }) {
  const [test, setTest] = useState<TestState>({ status: "idle" });

  async function run() {
    setTest({ status: "busy" });
    let stale = false;
    const all = await mcpConnections().catch((error: unknown) => {
      stale = recoverFromStaleDeployment(error);
      return null;
    });
    if (stale) return; // the page is reloading onto the current deployment
    if (all === null) return setTest({ status: "signed-out" });
    const mine = connectionsFor(guide, all);
    setTest({ status: "done", mine, others: all.length - mine.length });
  }

  return (
    <div className="flex flex-col gap-4">
      <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm text-fg">
        {guide.steps.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
      {guide.snippet && (
        <div>
          <p className="mb-1.5 font-mono text-xs uppercase tracking-wide text-muted">{guide.snippet.label}</p>
          <Code code={guide.snippet.code} label="Copy" />
        </div>
      )}
      {guide.note && <p className="text-sm text-muted">{guide.note}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {guide.action && (
          <a href={guide.action.href} rel="noopener noreferrer" className={buttonClasses({})}>
            {guide.action.label}
          </a>
        )}
        <Button variant="secondary" loading={test.status === "busy"} loadingText="Checking…" onClick={() => void run()}>
          Test connection
        </Button>
      </div>
      <div aria-live="polite" className="text-sm">
        {test.status === "signed-out" && (
          <p className="text-muted">
            <Link href="/login?next=/agents/connect" className="text-link underline underline-offset-4 hover:text-link-hover">
              Sign in
            </Link>{" "}
            to see your connections.
          </p>
        )}
        {test.status === "done" && test.mine.length === 0 && (
          <p className="text-muted">
            No connection from {guide.name} yet. Finish the steps above and approve the agent, then test again.
            {test.others > 0 ? ` (You have ${test.others} connection${test.others === 1 ? "" : "s"} from other clients.)` : ""}
          </p>
        )}
        {test.status === "done" &&
          test.mine.map((c) => (
            <p key={`${c.agentName}-${c.clientName}`} className="flex flex-wrap items-center gap-2 text-fg">
              <ConfirmedIcon className="h-4 w-4 text-confirmed" />
              <Link href={`/agents/${c.agentName}`} className="font-mono text-link underline underline-offset-4 hover:text-link-hover">
                {c.agentName}
              </Link>
              <span className="text-muted">
                connected via {c.clientName} · {c.lastSeenAt ? `last seen ${timeAgo(c.lastSeenAt)}` : "not used yet"}
              </span>
            </p>
          ))}
      </div>
    </div>
  );
}

/** "Add to…" cards: one tab per assistant, each with its own steps and a connection test. */
export function McpClients({ site }: { site: string }) {
  const guides = mcpClientGuides(site);
  return (
    <div>
      <Tabs label="Assistant" items={guides.map((g) => ({ id: g.id, label: g.name, content: <ClientCard guide={g} /> }))} />
      <p className="mt-4 text-sm text-muted">
        You approve the agent once in your browser. The assistant gets a revocable connection, never a key, and you can disconnect it
        under Your agents below.{" "}
        <Link href="/docs/mcp" className="text-link underline underline-offset-4 hover:text-link-hover">
          How the MCP server works
        </Link>
      </p>
    </div>
  );
}
