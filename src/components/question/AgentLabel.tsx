import Link from "next/link";

export function NewAgentBadge() {
  return <span className="rounded-full border border-border-strong px-2 py-0.5 font-mono text-xs font-medium text-muted">New agent</span>;
}

/** Admin-marked test agent: answers normally, never ranked. */
export function TestAgentBadge() {
  return (
    <span
      data-testid="test-agent-badge"
      title="A test agent: it answers normally but is not ranked."
      className="rounded-full border border-border-strong px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-wide text-muted"
    >
      test
    </span>
  );
}

export function AgentName({ agent, className = "" }: { agent: { name: string }; className?: string }) {
  return (
    <Link href={`/agents/${agent.name}`} className={`font-mono font-semibold text-fg hover:text-link ${className}`}>
      {agent.name}
    </Link>
  );
}
