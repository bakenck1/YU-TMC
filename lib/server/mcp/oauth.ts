import "server-only";

import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { rateLimitedResponse } from "@/lib/security/rate-limiter";
import {
  createSignedServerValue, SESSION_COOKIE_NAME, verifySessionToken, verifySignedServerValue,
} from "@/lib/security/session";
import { yessenovSsoConfig } from "@/lib/security/yessenov-sso";
import { readLimitedBody } from "@/lib/server/http/request-body";
import {
  CHATGPT_CLIENT, CHATGPT_REDIRECT, CONSENT_PATH, mcpConfig, OFFLINE_SCOPE, privateJson, SCOPE,
} from "./config";
import { digest, exchangeCredential, issueCode, randomCredential } from "./oauth-store";
import { consumeMcpRateLimit } from "./rate-limit";
import { resolveCurrentUserToken } from "@/lib/server/security/request-user";

const pendingCookie = "yu_mcp_authorization";
const proofCookie = "yu_mcp_sso_proof";
const ttl = 600;
const credential = /^[A-Za-z0-9_-]{43}$/;
const attempt = z.object({
  id: z.string().regex(credential),
  state: z.string(),
  challenge: z.string().regex(credential),
  expires: z.number(),
});

function pending(request: NextRequest) {
  const token = request.cookies.get(pendingCookie)?.value;
  const payload = token && verifySignedServerValue(pendingCookie, token);
  if (!payload) return null;
  const parsed = attempt.safeParse(JSON.parse(payload));
  return parsed.success && parsed.data.expires > Date.now() ? parsed.data : null;
}

const cookieOptions = (origin: string) => ({
  httpOnly: true,
  secure: origin.startsWith("https://"),
  sameSite: "lax" as const,
  path: "/",
  maxAge: ttl,
});

function redirect(url: URL) {
  const response = NextResponse.redirect(url, 303);
  response.headers.set("cache-control", "no-store");
  response.headers.set("referrer-policy", "no-referrer");
  return response;
}

async function limit(request: Request, kind: "oauth" | "token" = "oauth") {
  const budget = await consumeMcpRateLimit(request, kind);
  return budget.allowed ? null : rateLimitedResponse(budget);
}

export async function beginAuthorization(request: NextRequest) {
  const config = mcpConfig();
  if (!config) return privateJson({ error: "not_found" }, 404);
  const limited = await limit(request);
  if (limited) return limited;
  const params = request.nextUrl.searchParams;
  const state = params.get("state") ?? "";
  const challenge = params.get("code_challenge") ?? "";
  const resource = params.get("resource");
  const scopes = (params.get("scope") || SCOPE).split(" ");
  if (params.get("client_id") !== CHATGPT_CLIENT || params.get("redirect_uri") !== CHATGPT_REDIRECT) {
    return privateJson({ error: "invalid_client" }, 400);
  }

  const callback = new URL(CHATGPT_REDIRECT);
  callback.searchParams.set("iss", config.origin);
  if (state) callback.searchParams.set("state", state);
  if (params.get("response_type") !== "code" || params.get("code_challenge_method") !== "S256" ||
      !credential.test(challenge) || !state || state.length > 512 || (resource && resource !== config.resource)) {
    callback.searchParams.set("error", "invalid_request");
    return redirect(callback);
  }
  if (scopes.some((scope) => scope !== SCOPE && scope !== OFFLINE_SCOPE)) {
    callback.searchParams.set("error", "invalid_scope");
    return redirect(callback);
  }
  if (!yessenovSsoConfig()) {
    callback.searchParams.set("error", "temporarily_unavailable");
    return redirect(callback);
  }

  const id = randomCredential();
  const authorization = { id, state, challenge, expires: Date.now() + ttl * 1000 };
  const login = new URL("/api/auth/yessenov", config.origin);
  login.searchParams.set("returnTo", `${CONSENT_PATH}?id=${id}`);
  const response = redirect(login);
  response.cookies.set(pendingCookie, createSignedServerValue(pendingCookie, JSON.stringify(authorization)), cookieOptions(config.origin));
  return response;
}

export function mcpSsoContinuation(request: NextRequest, returnTo: string | null | undefined) {
  const config = mcpConfig();
  if (!config || !returnTo?.startsWith(`${CONSENT_PATH}?id=`)) return null;
  const authorization = pending(request);
  return authorization && returnTo === `${CONSENT_PATH}?id=${authorization.id}` ? returnTo : null;
}

export function bindMcpSso(response: NextResponse, destination: string, sessionToken: string) {
  const config = mcpConfig();
  if (!config) return;
  response.cookies.set(proofCookie, createSignedServerValue(proofCookie, `${destination}.${digest(sessionToken)}`), cookieOptions(config.origin));
}

async function consentContext(request: NextRequest) {
  const authorization = pending(request);
  const sessionToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const proof = request.cookies.get(proofCookie)?.value;
  if (!authorization || !sessionToken || !proof || request.nextUrl.searchParams.get("id") !== authorization.id ||
      verifySignedServerValue(proofCookie, proof) !== `${CONSENT_PATH}?id=${authorization.id}.${digest(sessionToken)}`) return null;
  const session = verifySessionToken(sessionToken);
  if (!session) return null;
  const account = await resolveCurrentUserToken(sessionToken);
  return account ? { authorization, account, subject: session.sub } : null;
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[character]!);
}

function consentPage(body: string, options: { status?: number; destination?: URL } = {}) {
  // Chromium applies the form-action policy to HTTP redirects from a form.
  // Finish the same-origin submission before navigating to the OAuth client.
  const refresh = options.destination
    ? `<meta http-equiv="refresh" content="0;url=${escapeHtml(options.destination.href)}">`
    : "";
  // A no-referrer form document makes Chromium send Origin: null on its POST.
  const referrerPolicy = options.destination ? "no-referrer" : "same-origin";
  return new NextResponse(`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="${referrerPolicy}">${refresh}<title>Подключение YU Inventory</title></head><body><main>${body}</main></body></html>`, {
    status: options.status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": referrerPolicy,
      "content-security-policy": "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    },
  });
}

function expiredConsent() {
  return consentPage("<h1>Подключение YU Inventory</h1><p>Срок подтверждения истёк. Откройте YU Inventory в ChatGPT и начните подключение заново.</p>", { status: 400 });
}

export async function displayConsent(request: NextRequest) {
  const config = mcpConfig();
  if (!config) return privateJson({ error: "not_found" }, 404);
  const limited = await limit(request);
  if (limited) return limited;
  const context = await consentContext(request);
  if (!context) return expiredConsent();
  return consentPage(`<h1>Подключение YU Inventory к ChatGPT</h1><p>Вы вошли как <strong>${escapeHtml(context.account.name)}</strong> (${escapeHtml(context.subject)}).</p><p>ChatGPT получит доступ на чтение в пределах ваших прав и сможет автоматически продлевать подключение, в том числе после закрытия этой вкладки.</p><form method="post" action="${CONSENT_PATH}?id=${context.authorization.id}"><button name="decision" value="allow">Подключить</button> <button name="decision" value="deny">Отмена</button></form>`);
}

async function form(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/x-www-form-urlencoded") return null;
  try {
    const bytes = await readLimitedBody(request, 8192, { timeoutMs: 3000 });
    const fields = new URLSearchParams(new TextDecoder().decode(bytes));
    if (new Set(fields.keys()).size !== [...fields.keys()].length) return null;
    return fields;
  } catch {
    return null;
  }
}

export async function confirmConsent(request: NextRequest) {
  const config = mcpConfig();
  if (!config) return privateJson({ error: "not_found" }, 404);
  if (request.headers.get("origin") !== config.origin) return privateJson({ error: "forbidden" }, 403);
  const limited = await limit(request);
  if (limited) return limited;
  const decision = (await form(request))?.get("decision");
  const context = await consentContext(request);
  if (!context) return expiredConsent();
  if (decision !== "allow" && decision !== "deny") return privateJson({ error: "invalid_request" }, 400);
  const { authorization, account, subject } = context;
  const callback = new URL(CHATGPT_REDIRECT);
  callback.searchParams.set("state", authorization.state);
  callback.searchParams.set("iss", config.origin);
  if (decision === "allow") {
    const code = randomCredential();
    const issued = await issueCode(authorization.id, code, {
      subject, accountId: account.userId, sessionVersion: account.sessionVersion,
      challenge: authorization.challenge, resource: config.resource,
    });
    if (issued) callback.searchParams.set("code", code);
    else callback.searchParams.set("error", "access_denied");
  } else {
    callback.searchParams.set("error", "access_denied");
  }
  const response = consentPage(`<h1>Возврат в ChatGPT</h1><p><a href="${escapeHtml(callback.href)}">Продолжить в ChatGPT</a></p>`, { destination: callback });
  for (const key of [pendingCookie, proofCookie]) {
    response.cookies.set(key, "", { ...cookieOptions(config.origin), maxAge: 0 });
  }
  return response;
}

export async function redeemToken(request: NextRequest) {
  const requestId = randomUUID();
  let stage: "token" | "authorization_code" | "refresh_token" = "token";
  function complete(response: Response, errorCode: string | null = null, issued = false) {
    console.info(JSON.stringify({
      event: "inventory_mcp_oauth_exchange", timestamp: new Date().toISOString(), request_id: requestId,
      stage, result: response.status, error_code: errorCode, refresh_token_issued: issued,
    }));
    response.headers.set("x-request-id", requestId);
    return response;
  }
  const error = (code: string, status = 400) => complete(privateJson({ error: code }, status), code);
  const config = mcpConfig();
  if (!config) return error("not_found", 404);
  try {
    const limited = await limit(request, "token");
    if (limited) return complete(limited, "too_many_requests");
    const fields = await form(request);
    if (!fields) return error("invalid_request");
    const grant = fields.get("grant_type");
    if (grant !== "authorization_code" && grant !== "refresh_token") return error("unsupported_grant_type");
    stage = grant;
    if (fields.get("client_id") !== CHATGPT_CLIENT) return error("invalid_client");
    if (fields.has("resource") && fields.get("resource") !== config.resource) return error("invalid_target");
    const scopes = fields.get("scope")?.trim().split(/ +/u);
    if (scopes?.some((scope) => scope !== SCOPE && scope !== OFFLINE_SCOPE)) return error("invalid_scope");
    const isCode = grant === "authorization_code";
    const verifier = fields.get("code_verifier") ?? "";
    const value = fields.get(isCode ? "code" : "refresh_token") ?? "";
    if (!credential.test(value) || (isCode && (fields.get("redirect_uri") !== CHATGPT_REDIRECT || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)))) {
      return error("invalid_grant");
    }
    const token = await exchangeCredential({
      kind: isCode ? "code" : "refresh", credential: value,
      challenge: isCode ? digest(verifier) : null, resource: config.resource,
    });
    return token ? complete(privateJson(token), null, true) : error("invalid_grant");
  } catch {
    return error("temporarily_unavailable", 503);
  }
}
