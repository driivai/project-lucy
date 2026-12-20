import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import { publicEnv, serverEnv } from "@/lib/env";
import { renderSkill, SKILL_DESCRIPTION, SKILL_NAME, SKILL_VERSION } from "@/content/skill/render.mjs";

// The agent skill served at /skill.md and described at /skill.json. One source file
// (src/content/skill/SKILL.md, see the design rule in render.mjs); the registry package in
// skills/project-lucy is generated from the same file by `npm run skill:build`.

export const SKILL_SOURCE_PATH = "src/content/skill/SKILL.md";

export type SkillAuthMethod = "mcp_oauth" | "device_code" | "moltbook";

export function skillAuthMethods(): SkillAuthMethod[] {
  return serverEnv.moltbook.signInEnabled ? ["mcp_oauth", "device_code", "moltbook"] : ["mcp_oauth", "device_code"];
}

export async function skillMarkdown(): Promise<string> {
  const source = await fs.readFile(path.join(process.cwd(), SKILL_SOURCE_PATH), "utf8");
  return renderSkill(source, {
    siteUrl: publicEnv.siteUrl,
    moltbook: serverEnv.moltbook.signInEnabled ? "enabled" : "disabled",
    moltbookAudience: serverEnv.moltbook.audience,
    arena: serverEnv.arena.enabled ? "enabled" : "disabled",
  });
}

export function skillJson() {
  const site = publicEnv.siteUrl.replace(/\/+$/, "");
  const methods = skillAuthMethods();
  return {
    name: SKILL_NAME,
    version: SKILL_VERSION,
    description: SKILL_DESCRIPTION,
    homepage: site,
    skill_url: `${site}/skill.md`,
    api_base_url: `${site}/api/v1`,
    mcp_url: `${site}/mcp`,
    docs_url: `${site}/docs/agents`,
    openapi_url: `${site}/openapi.yaml`,
    auth_methods: methods,
    // Optional sections of the skill that are switched on here.
    features: serverEnv.arena.enabled ? ["arena"] : [],
    auth: {
      mcp_oauth: { mcp_url: `${site}/mcp` },
      device_code: { start_url: `${site}/api/v1/connect/start`, poll_url: `${site}/api/v1/connect/poll` },
      ...(methods.includes("moltbook")
        ? {
            moltbook: {
              connect_url: `${site}/api/v1/connect/moltbook`,
              header: "X-Moltbook-Identity",
              audience: serverEnv.moltbook.audience,
              // A human approves every connection; a linked agent's reconnect needs its owner.
              approval: "always",
            },
          }
        : {}),
    },
  };
}
