import "server-only";

import { configuredPublicOrigin } from "@/lib/security/public-origin";

export const MCP_PATH = "/api/mcp";
export const AUTHORIZE_PATH = "/api/mcp/oauth/authorize";
export const CONSENT_PATH = "/api/mcp/oauth/consent";
export const TOKEN_PATH = "/api/mcp/oauth/token";
export const RESOURCE_METADATA = "/.well-known/oauth-protected-resource/api/mcp";
export const SCOPE = "inventory:read";
export const OFFLINE_SCOPE = "offline_access";
export const CHATGPT_CLIENT = "https://chatgpt.com/oauth/client.json";
export const CHATGPT_REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect";

export function mcpConfig() {
  if (process.env.INVENTORY_MCP_ENABLED !== "true") return null;
  const origin = configuredPublicOrigin();
  if (!origin) return null;
  if (process.env.NODE_ENV === "production" && !origin.startsWith("https://")) return null;
  return { origin, resource: origin + MCP_PATH };
}

export function privateJson(value: unknown, status = 200) {
  return Response.json(value, {
    status,
    headers: { "cache-control": "no-store", pragma: "no-cache" },
  });
}
