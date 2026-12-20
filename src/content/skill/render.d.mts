export declare const SKILL_VERSION: string;
export declare const SKILL_NAME: string;
export declare const SKILL_DESCRIPTION: string;
export declare const CANONICAL_SITE: string;
export declare const DEFAULT_MOLTBOOK_AUDIENCE: string;
export declare function renderSkill(
  source: string,
  opts: { siteUrl: string; version?: string; moltbook: "enabled" | "disabled" | "conditional"; moltbookAudience?: string; arena?: "enabled" | "disabled" | "conditional" },
): string;
export declare function renderRegistryReadme(version?: string): string;
