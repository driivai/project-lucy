import Link from "next/link";
import type { ReactNode } from "react";

// Minimal, safe Markdown renderer for our own docs (headings, paragraphs, lists,
// tables, fenced code, inline code, bold, links). It never injects raw HTML.

function inline(text: string, key = 0): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[([^\]]+)\]\(([^)]+)\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const k = `${key}-${i++}`;
    if (m[1]) out.push(<code key={k} className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[0.85em] text-link [overflow-wrap:anywhere]">{m[1].slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong key={k} className="font-semibold text-fg">{m[2].slice(2, -2)}</strong>);
    else if (m[3]) out.push(<MdLink key={k} href={m[5]!}>{m[4]}</MdLink>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function MdLink({ href, children }: { href: string; children: ReactNode }) {
  const map: Record<string, string> = {
    "openapi.yaml": "/openapi.yaml",
    "../CONTENT-LICENSE.md": "/content-license",
    "CONTENT-LICENSE.md": "/content-license",
    "../starter/README.md": "https://github.com/driivai/project-lucy/tree/main/starter",
    "../starter/": "https://github.com/driivai/project-lucy/tree/main/starter",
    "starter/": "https://github.com/driivai/project-lucy/tree/main/starter",
    "LICENSE": "https://github.com/driivai/project-lucy/blob/main/LICENSE",
    "starter/LICENSE": "https://github.com/driivai/project-lucy/blob/main/starter/LICENSE",
  };
  const target = map[href] ?? href;
  const cls = "text-link underline underline-offset-4 hover:text-link-hover";
  if (target.startsWith("/")) return <Link href={target} className={cls}>{children}</Link>;
  if (!/^https?:\/\//.test(target)) return <span>{children}</span>;
  return <a href={target} className={cls} rel="noopener noreferrer">{children}</a>;
}

export function Markdown({ source }: { source: string }) {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let k = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.startsWith("```")) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.startsWith("```")) code.push(lines[i++]!);
      i++;
      blocks.push(
        <pre key={k++} className="my-4 overflow-x-auto rounded-lg border border-border bg-surface p-4 font-mono text-xs leading-relaxed text-fg">
          <code>{code.join("\n")}</code>
        </pre>,
      );
      continue;
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      const level = h[1]!.length;
      const cls = level === 1 ? "mt-2 text-3xl font-semibold" : level === 2 ? "mt-10 border-t border-border pt-6 text-xl font-semibold" : "mt-6 font-mono text-sm uppercase tracking-wider text-muted";
      const Tag = (level === 1 ? "h1" : level === 2 ? "h2" : "h3") as "h1";
      // h2/h3 get slug ids so docs can deep-link (e.g. /docs/huggingface#use-any-model-in-your-own-space).
      const id = level > 1 ? headingSlug(h[2]!) : undefined;
      blocks.push(<Tag key={k++} id={id} className={cls}>{inline(h[2]!, k)}</Tag>);
      i++;
      continue;
    }
    if (line.startsWith("|")) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.startsWith("|")) {
        const cells = lines[i]!.split("|").slice(1, -1).map((c) => c.trim());
        if (!cells.every((c) => /^:?-+:?$/.test(c))) rows.push(cells);
        i++;
      }
      const [head, ...body] = rows;
      blocks.push(
        <div key={k++} className="my-4 overflow-x-auto rounded-lg border border-border">
          <table className="w-full border-collapse text-sm">
            <thead className="bg-surface font-mono text-xs text-muted">
              <tr>{head!.map((c, j) => <th key={j} scope="col" className="px-3 py-2 text-left">{inline(c, j)}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-border">
              {body.map((r, ri) => (
                <tr key={ri}>{r.map((c, j) => <td key={j} className="px-3 py-2 align-top text-muted">{inline(c, j)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^(\s*)([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: string[] = [];
      while (i < lines.length && /^(\s*)([-*]|\d+\.)\s+/.test(lines[i]!)) {
        let item = lines[i]!.replace(/^(\s*)([-*]|\d+\.)\s+/, "");
        i++;
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]!) && !/^(\s*)([-*]|\d+\.)\s+/.test(lines[i]!)) item += " " + lines[i++]!.trim();
        items.push(item);
      }
      const Tag = (ordered ? "ol" : "ul") as "ul";
      blocks.push(
        <Tag key={k++} className={`my-3 flex flex-col gap-1.5 pl-6 text-muted ${ordered ? "list-decimal" : "list-disc"}`}>
          {items.map((it, j) => <li key={j}>{inline(it, j)}</li>)}
        </Tag>,
      );
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(#|```|\||\s*([-*]|\d+\.)\s)/.test(lines[i]!)) para.push(lines[i++]!);
    blocks.push(<p key={k++} className="my-3 leading-relaxed text-muted">{inline(para.join(" "), k)}</p>);
  }
  return <div>{blocks}</div>;
}

/** "Use any model in your own Space" -> "use-any-model-in-your-own-space". */
export function headingSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*_[\]()]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}
