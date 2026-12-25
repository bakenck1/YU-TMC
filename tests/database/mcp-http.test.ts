import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as metadata } from "@/app/.well-known/oauth-protected-resource/api/mcp/route";
import { GET as discovery } from "@/app/.well-known/oauth-authorization-server/route";
import { GET as mcpGet, POST as mcp } from "@/app/api/mcp/route";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/lib/security/session";
import { CHATGPT_CLIENT, CHATGPT_REDIRECT, MCP_PATH, SCOPE } from "@/lib/server/mcp/config";
import { digest } from "@/lib/server/mcp/oauth-store";
import { consumeMcpRateLimit } from "@/lib/server/mcp/rate-limit";
import {
  beginAuthorization, bindMcpSso, confirmConsent, displayConsent, mcpSsoContinuation, redeemToken,
} from "@/lib/server/mcp/oauth";
import { database, setupTmcTransferDatabase, teardownTmcTransferDatabase } from "./support/tmc-transfer-request-database";

const origin = "https://inventory.test";
const resource = origin + MCP_PATH;
const authPath = "/api/mcp/oauth/authorize";
const tokenPath = "/api/mcp/oauth/token";
const user = { email: "inventory-mcp@example.test", name: "MCP Employee", role: "employee" } as const;
const userId = randomUUID();
const verifier = randomBytes(32).toString("base64url");
const authorization = {
  client_id: CHATGPT_CLIENT, redirect_uri: CHATGPT_REDIRECT, response_type: "code",
  code_challenge_method: "S256", code_challenge: digest(verifier), scope: SCOPE,
  state: "test-connection-state", resource,
};

function requestAuthorization(fields = authorization) {
  return beginAuthorization(new NextRequest(`${origin}${authPath}?${new URLSearchParams(fields)}`));
}

function token(fields: Record<string, string>) {
  return redeemToken(new NextRequest(origin + tokenPath, {
    method: "POST",
    body: new URLSearchParams({ client_id: CHATGPT_CLIENT, resource, ...fields }),
  }));
}

function rpc(method: string, params: unknown, accessToken?: string, extraHeaders: Record<string, string> = {}) {
  return mcp(new Request(resource, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      ...extraHeaders,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }));
}

describe("Inventory remote MCP", () => {
  beforeAll(async () => {
    vi.stubEnv("APP_PUBLIC_ORIGIN", origin);
    vi.stubEnv("INVENTORY_MCP_ENABLED", "true");
    vi.stubEnv("YESSENOV_OIDC_CLIENT_ID", "inventory-test");
    vi.stubEnv("YESSENOV_OIDC_CLIENT_SECRET", randomBytes(32).toString("base64url"));
    vi.stubEnv("YESSENOV_OIDC_REDIRECT_URI", origin + "/api/auth/yessenov/callback");
    await setupTmcTransferDatabase();
    await database.query(
      `insert into yu_inventory.users (id, code, email, full_name, role, created_at, updated_at)
       values ($1, 'mcp-user', $2, $3, 'employee', now(), now())`,
      [userId, user.email, user.name],
    );
  });

  afterAll(async () => {
    await teardownTmcTransferDatabase();
    vi.unstubAllEnvs();
  });

  it("discovers the exact resource and blocks anonymous requests, foreign origins and unregistered redirects", async () => {
    expect(await metadata().json()).toMatchObject({ resource, authorization_servers: [origin], scopes_supported: [SCOPE, "offline_access"] });
    expect(await discovery().json()).toMatchObject({ code_challenge_methods_supported: ["S256"], issuer: origin });
    const unauthorized = await rpc("tools/list", {});
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("www-authenticate")).toContain("oauth-protected-resource/api/mcp");
    const browserResponse = await mcpGet(new Request(resource, { headers: { accept: "text/html" } }));
    expect(browserResponse.status).toBe(401);
    expect(browserResponse.headers.get("www-authenticate")).toBe(unauthorized.headers.get("www-authenticate"));
    expect(await browserResponse.text()).toContain("Открыть плагины ChatGPT");
    expect((await rpc("tools/list", {}, undefined, { origin: "https://external.test" })).status).toBe(403);
    expect((await requestAuthorization({ ...authorization, redirect_uri: "https://external.test" })).status).toBe(400);
  });

  it("uses a YESSENOV-bound consent, single-use PKCE exchange, live permissions and rotating refresh tokens", async () => {
    const started = await requestAuthorization();
    expect(started.status).toBe(303);
    const pending = started.headers.get("set-cookie")!.split(";", 1)[0];
    const yessenov = new URL(started.headers.get("location")!);
    const destination = yessenov.searchParams.get("returnTo")!;
    const session = createSessionToken(user, 600, 1);
    const sessionCookie = `${SESSION_COOKIE_NAME}=${session}`;
    const unbound = new NextRequest(origin + destination, { headers: { cookie: `${pending}; ${sessionCookie}` } });
    expect((await displayConsent(unbound)).status).toBe(400);

    const callback = new NextRequest(origin + "/api/auth/yessenov/callback", { headers: { cookie: pending } });
    expect(mcpSsoContinuation(callback, destination)).toBe(destination);
    const ssoResponse = new NextResponse();
    bindMcpSso(ssoResponse, destination, session);
    const proof = ssoResponse.headers.get("set-cookie")!.split(";", 1)[0];
    const cookie = [pending, proof, sessionCookie].join("; ");
    const browser = new NextRequest(origin + destination, { headers: { cookie } });
    const consentPage = await displayConsent(browser);
    expect(consentPage.headers.get("referrer-policy")).toBe("same-origin");
    const consentPageHtml = await consentPage.text();
    expect(consentPageHtml).toContain(user.name);
    expect(consentPageHtml).toContain('<meta name="referrer" content="same-origin">');

    function consent() {
      return confirmConsent(new NextRequest(origin + destination, {
        method: "POST", headers: { origin, cookie }, body: new URLSearchParams({ decision: "allow" }),
      }));
    }
    const response = await consent();
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("content-security-policy")).toContain("form-action 'self'");
    const confirmation = await response.text();
    const callbackUrl = confirmation.match(/<meta http-equiv="refresh" content="0;url=([^"]+)">/)?.[1];
    expect(callbackUrl).toBeTruthy();
    expect(confirmation).toContain(`href="${callbackUrl}"`);
    const returnUrl = new URL(callbackUrl!.replaceAll("&amp;", "&"));
    expect(returnUrl.origin).toBe(new URL(CHATGPT_REDIRECT).origin);
    expect(returnUrl.searchParams.get("iss")).toBe(origin);
    expect(returnUrl.searchParams.get("state")).toBe(authorization.state);
    const replay = await (await consent()).text();
    expect(replay).toContain("error=access_denied");
    expect(replay).not.toContain("&amp;code=");
    const expired = await confirmConsent(new NextRequest(origin + destination, {
      method: "POST", headers: { origin }, body: new URLSearchParams({ decision: "allow" }),
    }));
    expect(expired.status).toBe(400);
    expect(await expired.text()).toContain("начните подключение заново");
    const grant = {
      grant_type: "authorization_code", code: returnUrl.searchParams.get("code")!,
      redirect_uri: CHATGPT_REDIRECT, code_verifier: verifier,
    };
    expect((await token({ ...grant, code_verifier: randomBytes(32).toString("base64url") })).status).toBe(400);
    const redeemed = await token(grant);
    expect(redeemed.status).toBe(200);
    const { access_token: access, refresh_token: refresh, scope } = await redeemed.json();
    expect(refresh).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(scope).toBe(`${SCOPE} offline_access`);
    expect((await token(grant)).status).toBe(400);

    const initialized = await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } }, access);
    expect(initialized.status).toBe(200);
    expect((await initialized.json()).result.instructions).toContain("Yessenov University");

    const listing = await (await rpc("tools/list", {}, access)).json();
    const names = listing.result.tools.map((tool: { name: string }) => tool.name);
    expect(names).toContain("my_inventory");
    expect(names).not.toContain("one_c_registry");
    const call = await (await rpc("tools/call", { name: "whoami", arguments: {} }, access)).json();
    expect(JSON.parse(call.result.content[0].text)).toMatchObject({ fullName: user.name, role: "employee" });

    await database.query("update yu_inventory.mcp_credentials set expires_at = now() - interval '1 second' where digest = $1", [digest(access)]);
    const expiredAccess = await rpc("tools/list", {}, access);
    expect(expiredAccess.status).toBe(401);
    expect(expiredAccess.headers.get("www-authenticate")).toContain('error="invalid_token"');
    await database.query("update yu_inventory.mcp_credentials set expires_at = now() + interval '1 day' where digest = $1", [digest(refresh)]);
    const refreshed = await token({ grant_type: "refresh_token", refresh_token: refresh });
    expect(refreshed.status).toBe(200);
    const { access_token: renewedAccess, refresh_token: renewedRefresh } = await refreshed.json();
    expect(renewedRefresh).not.toBe(refresh);
    expect((await rpc("tools/call", { name: "whoami", arguments: {} }, renewedAccess)).status).toBe(200);
    const renewal = await database.query("select expires_at > now() + interval '89 days' as renewed from yu_inventory.mcp_credentials where digest = $1", [digest(renewedRefresh)]);
    expect(renewal.rows).toEqual([{ renewed: true }]);
    expect((await token({ grant_type: "refresh_token", refresh_token: refresh })).status).toBe(400);
    await database.query("update yu_inventory.users set version = version + 1 where id = $1", [userId]);
    expect((await rpc("tools/list", {}, renewedAccess)).status).toBe(401);
    const sharedGateway = new Request(resource);
    for (let i = 0; i < 180; i++) await consumeMcpRateLimit(sharedGateway, "anonymous");
    expect((await rpc("tools/list", {})).status).toBe(429);
    expect((await token({ grant_type: "refresh_token", refresh_token: renewedRefresh })).status).toBe(400);
  });
});
