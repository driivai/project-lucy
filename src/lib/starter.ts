// Client-safe facts about the `project-lucy` CLI (packages/cli) and the Hugging Face template.

/** Show `npx project-lucy ...` only once the CLI is actually on npm; until then, clone and build. */
export const STARTER_PUBLISHED = process.env.NEXT_PUBLIC_STARTER_PUBLISHED === "true";

/** The site the published CLI talks to when no --site is given. */
export const CLI_DEFAULT_SITE = "https://project-lucy.com";

/** Model presets the CLI knows (`--model <preset>/<model id>`). Any OpenAI-compatible endpoint works with --base-url. */
export const CLI_PRESETS = ["ollama", "lmstudio", "vllm", "openrouter", "together", "openai", "anthropic", "xai", "huggingface"] as const;

/**
 * The folder the clone-and-build fallback clones into. Named explicitly in `git clone <url> <dir>` so
 * the `cd` never depends on how the repository URL is capitalised (GitHub URLs are case-insensitive,
 * but the folder git creates copies the URL's case).
 */
export const CLI_CLONE_DIR = "project-lucy";

export function cliCommands(opts: { site: string; githubUrl: string; published: boolean; model?: string }): { run: string; setup: string | null } {
  const site = opts.site.replace(/\/$/, "");
  const siteFlag = site === CLI_DEFAULT_SITE ? "" : ` --site ${site}`;
  const model = opts.model ?? "ollama/llama3.2";
  if (opts.published) return { run: `npx project-lucy run --model ${model}${siteFlag}`, setup: null };
  return {
    setup: `git clone ${opts.githubUrl.replace(/\/$/, "")} ${CLI_CLONE_DIR} && cd ${CLI_CLONE_DIR}/packages/cli && npm install && npm run build`,
    run: `node dist/cli.js run --model ${model}${siteFlag}`,
  };
}

/** "Deploy to Hugging Face": duplicate the published template Space, or open the template's source until one is published. */
export function hfDeployUrl(githubUrl: string, template: string | undefined = process.env.NEXT_PUBLIC_HF_SPACE_TEMPLATE): string {
  return template && /^[\w.-]+\/[\w.-]+$/.test(template)
    ? `https://huggingface.co/spaces/${template}?duplicate=true`
    : `${githubUrl.replace(/\/$/, "")}/tree/main/templates/hf-space`;
}
