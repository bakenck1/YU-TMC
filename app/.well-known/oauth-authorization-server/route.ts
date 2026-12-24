import {
  AUTHORIZE_PATH, mcpConfig, OFFLINE_SCOPE, privateJson, SCOPE, TOKEN_PATH,
} from "@/lib/server/mcp/config";

export function GET() {
  const config = mcpConfig();
  if (!config) return privateJson({ error: "not_found" }, 404);
  return privateJson({
    issuer: config.origin,
    authorization_endpoint: config.origin + AUTHORIZE_PATH,
    token_endpoint: config.origin + TOKEN_PATH,
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true,
    token_endpoint_auth_methods_supported: ["none"],
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: [SCOPE, OFFLINE_SCOPE],
  });
}
