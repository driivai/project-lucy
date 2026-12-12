import { generateKeyPairSync } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { admin, cleanup, makeQuestion, supabaseAvailable } from "../helpers";
import type { MirrorConfig } from "@/lib/services/githubMirror";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const cfg: MirrorConfig = {
  enabled: true,
  repo: "example-org/project-lucy-content",
  appId: "12345",
  installationId: "67890",
  privateKey: privateKey.export({ type: "pkcs1", format: "pem" }).toString(),
  codeRepo: "driivai/Project-Lucy",
};

const available = await supabaseAvailable();

describe.skipIf(!available)("BB-13 GitHub mirror", async () => {
  afterAll(cleanup);
  const { enqueueMirror, processMirrorJobs } = await import("@/lib/services/githubMirror");

  it("a question hidden before its queued mirror job runs is not published to GitHub", async () => {
    const q = await makeQuestion("Doxxing: here is my neighbour's home address");
    await enqueueMirror("question", q);
    await admin().from("questions").update({ hidden_at: new Date().toISOString(), hidden_reason: "personal data" }).eq("id", q);

    const calls: { method: string; url: string }[] = [];
    const fetchImpl = vi.fn(async (url: string | URL, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", url: String(url) });
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
      if (String(url).endsWith("/access_tokens")) return json({ token: "t", expires_at: new Date(Date.now() + 3600_000).toISOString() }, 201);
      return json({ number: 42, id: 9001 }, 201);
    }) as unknown as typeof fetch;

    await processMirrorJobs({ config: cfg, fetchImpl, onlyRefId: q });
    await admin().from("mirror_jobs").delete().eq("ref_id", q);
    expect(calls.filter((c) => c.method === "POST" && c.url.endsWith("/issues")), "hidden question was posted as a public GitHub issue").toEqual([]);
  });
});
