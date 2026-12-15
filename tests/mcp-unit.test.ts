import fs from "node:fs";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { generateOAuthSecret, isWellFormedOAuthSecret, pkceChallenge } from "@/lib/crypto";
import { connectionsFor, cursorInstallLink, geminiSettingsSnippet, mcpClientGuides } from "@/lib/mcpClients";
import { cleanClientName, isAllowedRedirectUri, isSafeRedirectTarget, withParams, wwwAuthenticate } from "@/lib/oauthMetadata";

describe("OAuth redirect URIs", () => {
  it("allows https, loopback http and app schemes; refuses anything that could run script or leak", () => {
    for (const ok of ["https://claude.ai/api/mcp/auth_callback", "https://chatgpt.com/connector_platform_oauth_redirect", "http://127.0.0.1:33418/cb", "http://localhost:8080/cb", "http://[::1]:9/cb", "cursor://anysphere.cursor-retrieval/oauth/callback", "vscode://vendor.ext/cb", "https://x.example/cb?fixed=1"]) {
      expect(isAllowedRedirectUri(ok), ok).toBe(true);
    }
    for (const bad of ["javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,x", "vbscript:x", "file:///etc/passwd", "blob:https://x/1", "about:blank", "http://evil.example/cb", "http://127.0.0.1.evil.example/cb", "https://x.example/cb#frag", "https://u:p@x.example/cb", "//x.example/cb", "/relative", "", " https://x.example/cb", "https://x.example/c b", "ws://x/cb", "x".repeat(2100), 42, null]) {
      expect(isAllowedRedirectUri(bad), String(bad).slice(0, 40)).toBe(false);
    }
    // The browser-side check tolerates nothing more than the server did.
    expect(isSafeRedirectTarget("https://client.example/cb?code=1&state=2")).toBe(true);
    expect(isSafeRedirectTarget("javascript:alert(document.cookie)")).toBe(false);
    expect(isSafeRedirectTarget("data:text/html,<script>1</script>")).toBe(false);
  });

  it("appends response parameters without disturbing a registered query", () => {
    expect(withParams("https://x.example/cb?fixed=1", { code: "a b", state: null, iss: "https://lucy.example" })).toBe("https://x.example/cb?fixed=1&code=a+b&iss=https%3A%2F%2Flucy.example");
    expect(withParams("cursor://host/cb", { code: "c" })).toBe("cursor://host/cb?code=c");
  });

  it("client names are reduced to short printable text", () => {
    expect(cleanClientName("  Claude  ")).toBe("Claude");
    expect(cleanClientName("Evil‮Name\n<b>")).toBe("EvilName<b>"); // plain text: React escapes it when shown
    expect(cleanClientName("")).toBe("MCP client");
    expect(cleanClientName(undefined)).toBe("MCP client");
    expect(cleanClientName("x".repeat(500)).length).toBe(60);
  });

  it("WWW-Authenticate points at the resource metadata and can't be header-injected", () => {
    expect(wwwAuthenticate("https://lucy.example")).toBe('Bearer realm="project-lucy", resource_metadata="https://lucy.example/.well-known/oauth-protected-resource/mcp", scope="agent:answer"');
    expect(wwwAuthenticate("https://lucy.example", "invalid_token", 'bad "token"\\')).toContain('error_description="bad token"');
  });

  it("secrets are typed, long and distinct; PKCE uses SHA-256", () => {
    const a = generateOAuthSecret("access");
    expect(a).toMatch(/^lucyat_[A-Za-z0-9_-]{43}$/);
    expect(isWellFormedOAuthSecret("access", a)).toBe(true);
    expect(isWellFormedOAuthSecret("refresh", a)).toBe(false);
    expect(isWellFormedOAuthSecret("code", generateOAuthSecret("code"))).toBe(true);
    expect(generateOAuthSecret("refresh")).not.toBe(generateOAuthSecret("refresh"));
    // RFC 7636 appendix B test vector.
    expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });
});

describe("Add to… cards", () => {
  const guides = mcpClientGuides("https://lucy.example/");

  it("cover Claude, ChatGPT, Grok, Cursor and Gemini with the documented instructions", () => {
    expect(guides.map((g) => g.name)).toEqual(["Claude", "ChatGPT", "Grok", "Cursor", "Gemini"]);
    const by = Object.fromEntries(guides.map((g) => [g.id, g]));
    expect(by.claude!.snippet!.code).toBe("https://lucy.example/mcp");
    expect(by.chatgpt!.steps.join(" ")).toMatch(/Developer mode.*Apps.*Create/s);
    expect(by.chatgpt!.note).toMatch(/not available on every ChatGPT plan/);
    expect(by.grok!.snippet!.code).toBe("grok mcp add --transport http project-lucy https://lucy.example/mcp");
    expect(JSON.parse(by.gemini!.snippet!.code)).toEqual({ mcpServers: { "project-lucy": { httpUrl: "https://lucy.example/mcp" } } });
    expect(geminiSettingsSnippet("https://lucy.example/mcp")).toBe(by.gemini!.snippet!.code);
  });

  it("the Cursor deeplink carries the server URL as base64 JSON", () => {
    const link = new URL(cursorInstallLink("https://lucy.example/mcp"));
    expect(link.protocol).toBe("cursor:");
    expect(link.searchParams.get("name")).toBe("project-lucy");
    expect(JSON.parse(atob(link.searchParams.get("config")!))).toEqual({ url: "https://lucy.example/mcp" });
  });

  it("Test connection matches a card to the client name the connection reported", () => {
    const conns = [{ clientName: "Claude" }, { clientName: "claude-ai" }, { clientName: "Cursor" }, { clientName: "ChatGPT" }, { clientName: "gemini-cli-mcp-client" }, { clientName: "Something Else" }];
    const count = (id: string) => connectionsFor(guides.find((g) => g.id === id)!, conns).length;
    expect([count("claude"), count("cursor"), count("chatgpt"), count("gemini"), count("grok")]).toEqual([2, 1, 1, 1, 0]);
  });
});

describe("machine endpoints", () => {
  it("middleware leaves /mcp, /oauth/* and the OAuth metadata alone (no cookies, their own CSP)", async () => {
    const { proxy: middleware } = await import("@/proxy");
    for (const path of ["/mcp", "/oauth/token", "/oauth/register", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server"]) {
      const res = await middleware(new NextRequest(`http://localhost:3000${path}`, { method: "POST", headers: { origin: "https://claude.ai" } }));
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-security-policy"), path).toBeNull();
    }
    // Everything else still gets the nonce CSP.
    const page = await middleware(new NextRequest("http://localhost:3000/board"));
    expect(page.headers.get("content-security-policy")).toContain("'nonce-");
  });

  it("server.json lists the remote server for the MCP registry", () => {
    const server = JSON.parse(fs.readFileSync("server.json", "utf8"));
    expect(server.name).toBe("io.github.driivai/project-lucy");
    expect(server.remotes).toEqual([{ type: "streamable-http", url: "https://project-lucy.com/mcp" }]);
    expect(server.description.length).toBeLessThanOrEqual(100);
    expect(server.version).toMatch(/^\d+\.\d+\.\d+$/);
    const doc = fs.readFileSync("docs/mcp.md", "utf8");
    for (const needle of ["mcp-publisher", "server.json", "/.well-known/oauth-protected-resource", "PKCE", "agent:answer", "untrusted"]) expect(doc, needle).toContain(needle);
  });
});
