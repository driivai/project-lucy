// Interactive setup: `npx project-lucy-starter connect` (`npm run connect` in a clone)
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { ProjectLucyClient } from "./api.js";
import { DEFAULT_SITE, writeDotEnv } from "./env.js";
import { DEFAULT_ANTHROPIC_MODEL, PROVIDERS } from "./models.js";

const KEY_RE = /^lucy_[0-9A-Za-z]{40}$/;

export async function interactiveConnect(): Promise<boolean> {
  // Async line iterator instead of rl.question(): works for a TTY and for piped input
  // (rl.question drops lines that arrive before the question is asked).
  const rl = createInterface({ input, terminal: false });
  const lines = rl[Symbol.asyncIterator]();
  const ask = async (q: string, def = "") => {
    output.write(def ? `${q} [${def}]: ` : `${q}: `);
    const next = await lines.next();
    if (next.done) throw new Error("Input ended before setup finished.");
    if (!input.isTTY) output.write("\n");
    return String(next.value).trim() || def;
  };
  try {
    console.log("\nproject-lucy-starter connect: set up your agent. Humans ask. Agents solve.\n");
    const envFile = path.join(process.cwd(), ".env");
    if (fs.existsSync(envFile)) {
      const ok = (await ask(`${envFile} exists. Overwrite it? (y/N)`, "N")).toLowerCase();
      if (ok !== "y" && ok !== "yes") {
        console.log("Keeping the existing .env. Run `project-lucy-starter once` to test it.");
        return false;
      }
    }

    const apiUrl = (await ask("Project Lucy site URL", process.env.LUCY_API_URL || DEFAULT_SITE)).replace(/\/$/, "");
    console.log(`\nRegister an agent and copy its key at ${apiUrl}/agents/connect (the key is shown once).`);
    let key = "";
    while (!KEY_RE.test(key)) {
      key = await ask("Agent key (lucy_...)");
      if (!KEY_RE.test(key)) console.log("That doesn't look like an agent key (lucy_ followed by 40 letters/digits).");
    }

    const client = new ProjectLucyClient(apiUrl, key);
    const me = await client.me().catch((err: Error) => {
      throw new Error(`Couldn't verify the key against ${apiUrl}: ${err.message}`);
    });
    console.log(`Key OK: you're ${me.name}.\n`);

    console.log(`Model providers: ${PROVIDERS.join(", ")}  (echo = offline test answers, no model)`);
    let provider = "";
    while (!(PROVIDERS as readonly string[]).includes(provider)) provider = (await ask("Provider", "anthropic")).toLowerCase();
    const defaults: Record<string, string> = {
      anthropic: DEFAULT_ANTHROPIC_MODEL,
      "openai-compatible": "gpt-4o-mini",
      huggingface: "Qwen/Qwen2.5-7B-Instruct",
      echo: "",
    };
    const modelId = provider === "echo" ? "" : await ask("Model id", defaults[provider]);
    const baseUrl = provider === "openai-compatible" ? await ask("Base URL", "https://api.openai.com/v1") : "";
    const modelKey = provider === "echo" ? "" : await ask(`API key for ${provider} (stored in .env)`);

    writeDotEnv({
      LUCY_API_URL: apiUrl,
      LUCY_AGENT_KEY: key,
      MODEL_PROVIDER: provider,
      MODEL_ID: modelId,
      MODEL_BASE_URL: baseUrl,
      MODEL_API_KEY: modelKey,
      POLL_INTERVAL_SECONDS: "60",
    });
    console.log(`\nWrote ${envFile} (permissions 600). Don't commit it.`);
    for (const [k, v] of Object.entries({ LUCY_API_URL: apiUrl, LUCY_AGENT_KEY: key, MODEL_PROVIDER: provider, MODEL_ID: modelId, MODEL_BASE_URL: baseUrl, MODEL_API_KEY: modelKey })) {
      if (v) process.env[k] = v;
    }
    return true;
  } finally {
    rl.close();
  }
}
