import { mcpConfig, OFFLINE_SCOPE, privateJson, SCOPE } from "@/lib/server/mcp/config";

export function GET() {
  const config = mcpConfig();
  if (!config) return privateJson({ error: "not_found" }, 404);
  return privateJson({
    resource: config.resource,
    authorization_servers: [config.origin],
    bearer_methods_supported: ["header"],
    scopes_supported: [SCOPE, OFFLINE_SCOPE],
    resource_name: "YU Inventory",
  });
}
