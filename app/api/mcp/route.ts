import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { ApplicationError } from "@/lib/domain/application-error";
import { rateLimitedResponse } from "@/lib/security/rate-limiter";
import { readLimitedBody } from "@/lib/server/http/request-body";
import { mcpConfig, privateJson, RESOURCE_METADATA, SCOPE } from "@/lib/server/mcp/config";
import { accountForToken } from "@/lib/server/mcp/oauth-store";
import { consumeMcpRateLimit } from "@/lib/server/mcp/rate-limit";
import { createInventoryMcp } from "@/lib/server/mcp/tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const browserHelp = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>YU Inventory MCP</title></head><body><main><h1>Подключение YU Inventory</h1><p>Откройте плагин YU Inventory в ChatGPT, нажмите «Connect» и войдите через YESSENOV ID.</p><p><a href="https://chatgpt.com/plugins">Открыть плагины ChatGPT</a></p></main></body></html>`;

async function handle(request: Request) {
  const config = mcpConfig();
  if (!config) return privateJson({ error: "not_found" }, 404);
  const origin = request.headers.get("origin");
  if (origin && origin !== config.origin && origin !== "https://chatgpt.com") {
    return privateJson({ error: "forbidden_origin" }, 403);
  }

  const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  const account = token ? await accountForToken(token, config.resource) : null;
  const limit = await consumeMcpRateLimit(request, account ? "account" : "anonymous", account?.userId);
  if (!limit.allowed) return rateLimitedResponse(limit);
  if (!account) {
    const isBrowserNavigation = request.method === "GET" &&
      (request.headers.get("accept") ?? "").includes("text/html");
    return new Response(isBrowserNavigation ? browserHelp : null, {
      status: 401,
      headers: {
        "cache-control": "no-store",
        "www-authenticate": `Bearer ${token ? 'error="invalid_token", ' : ""}resource_metadata="${config.origin}${RESOURCE_METADATA}", scope="${SCOPE}"`,
        ...(isBrowserNavigation ? { "content-type": "text/html; charset=utf-8" } : {}),
      },
    });
  }

  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { allow: "POST", "cache-control": "no-store" } });
  }
  const type = request.headers.get("content-type")?.split(";")[0]?.trim()?.toLowerCase();
  if (type !== "application/json") return privateJson({ error: "unsupported_media_type" }, 415);

  let body: unknown;
  try {
    const bytes = await readLimitedBody(request, 64 * 1024, { timeoutMs: 4000 });
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    const status = error instanceof ApplicationError && error.kind === "payload_too_large" ? 413 : 400;
    return privateJson({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid request body" } }, status);
  }

  const server = createInventoryMcp(account, config.origin, request.headers);
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  try {
    await server.connect(transport);
    const response = await transport.handleRequest(request, { parsedBody: body });
    const headers = new Headers(response.headers);
    headers.set("cache-control", "no-store");
    return new Response(response.body, { status: response.status, headers });
  } finally {
    await server.close();
  }
}

export async function POST(request: Request) {
  try {
    return await handle(request);
  } catch (error) {
    console.error("inventory_mcp_failed", error instanceof Error ? error.name : "UnknownError");
    return privateJson({ error: "inventory_unavailable" }, 503);
  }
}

export { POST as GET, POST as DELETE };
