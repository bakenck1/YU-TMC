import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { getDatabasePool } from "@/lib/db/client";
import { getApplicationServices } from "@/lib/server/application";
import { createServerValueDigest } from "@/lib/security/session";
import { CHATGPT_CLIENT, OFFLINE_SCOPE, SCOPE } from "./config";

const table = "yu_inventory.mcp_credentials";
const accessSeconds = 600;
const refreshSeconds = 90 * 24 * 60 * 60;
const refreshRetrySeconds = 30;

export interface AccountBinding {
  subject: string;
  accountId: string;
  sessionVersion: number;
  resource: string;
  issuer?: string;
  clientId?: string;
  scopes?: string[];
}

interface CodeBinding extends AccountBinding {
  challenge: string;
}

interface ExchangeBinding extends CodeBinding {
  rotated?: boolean;
}

export function randomCredential() {
  return randomBytes(32).toString("base64url");
}

export function digest(value: string) {
  return createHash("sha256").update(value).digest("base64url");
}

export async function activeAccount(binding: AccountBinding) {
  const account = await getApplicationServices().users.resolveCurrentAccount(binding.subject);
  return account?.userId === binding.accountId && account.sessionVersion === binding.sessionVersion
    ? account
    : null;
}

export async function issueCode(attemptId: string, code: string, binding: CodeBinding) {
  const pool = getDatabasePool();
  await pool.query(`delete from ${table} where expires_at <= now()`);
  const issued = await pool.query(
    `with consent as (
       insert into ${table} (digest, kind, binding, expires_at)
       values ($1, 'consent', '{}', now() + interval '10 minutes')
       on conflict (digest) do nothing returning digest
     )
     insert into ${table} (digest, kind, binding, expires_at)
     select $2, 'code', $3, now() + interval '90 seconds' from consent`,
    [digest(attemptId), digest(code), { ...binding, issuer: new URL(binding.resource).origin, clientId: CHATGPT_CLIENT }],
  );
  return issued.rowCount === 1;
}

export async function exchangeCredential(input: {
  kind: "code" | "refresh";
  credential: string;
  challenge: string | null;
  resource: string;
}) {
  const pool = getDatabasePool();
  const conditions = `digest = $1 and kind = $2 and expires_at > clock_timestamp()
    and binding->>'resource' = $3 and (kind = 'refresh' or binding->>'challenge' = $4)
    and coalesce(binding->>'issuer', $5) = $5 and coalesce(binding->>'clientId', $6) = $6`;
  const issuer = new URL(input.resource).origin;
  const values = [digest(input.credential), input.kind, input.resource, input.challenge, issuer, CHATGPT_CLIENT];
  const { rows: [candidate] } = await pool.query<{ binding: ExchangeBinding }>(
    `select binding from ${table} where ${conditions}`, values,
  );
  if (!candidate || !(await activeAccount(candidate.binding))) return null;

  const db = await pool.connect();
  try {
    await db.query("begin");
    const { rows: [record] } = await db.query<{ binding: ExchangeBinding }>(
      input.kind === "code"
        ? `delete from ${table} where ${conditions} returning binding`
        : `select binding from ${table} where ${conditions} for update`,
      values,
    );
    if (!record) {
      await db.query("rollback");
      return null;
    }

    const { subject, accountId, sessionVersion, resource, scopes = [SCOPE] } = record.binding;
    const binding = { subject, accountId, sessionVersion, resource, issuer, clientId: CHATGPT_CLIENT, scopes };
    const refreshToken = input.kind === "refresh"
      ? createServerValueDigest("mcp-refresh-successor", input.credential)
      : randomCredential();
    const accessToken = input.kind === "refresh"
      ? createServerValueDigest("mcp-access-successor", input.credential)
      : randomCredential();
    const scope = [...scopes, OFFLINE_SCOPE].join(" ");

    // Retries can recover the same pair briefly, while PostgreSQL serializes
    // rotations of the incoming token. The database stores only digests.
    if (record.binding.rotated) {
      const { rows: [issued] } = await db.query<{ expires_in: number }>(
        `select ceil(extract(epoch from (a.expires_at - clock_timestamp())))::int as expires_in
         from ${table} a join ${table} r on r.digest = $2
         where a.digest = $1 and a.kind = 'access' and a.expires_at > clock_timestamp()
           and r.kind = 'refresh' and r.expires_at > clock_timestamp()
           and not (r.binding ? 'rotated')
         for share of r`,
        [digest(accessToken), digest(refreshToken)],
      );
      await db.query("commit");
      return issued ? { token_type: "Bearer", access_token: accessToken, expires_in: issued.expires_in, refresh_token: refreshToken, scope } : null;
    }
    await db.query(
      `insert into ${table} (digest, kind, binding, expires_at)
       values ($1, 'access', $2, now() + $3 * interval '1 second')`,
      [digest(accessToken), binding, accessSeconds],
    );

    await db.query(
      `insert into ${table} (digest, kind, binding, expires_at)
       values ($1, 'refresh', $2, now() + $3 * interval '1 second')`,
      [digest(refreshToken), binding, refreshSeconds],
    );
    if (input.kind === "refresh") {
      await db.query(
        `update ${table} set binding = binding || '{"rotated":true}'::jsonb,
         expires_at = least(expires_at, clock_timestamp() + $2 * interval '1 second')
         where digest = $1`,
        [values[0], refreshRetrySeconds],
      );
    }

    await db.query("commit");
    return {
      token_type: "Bearer",
      access_token: accessToken,
      expires_in: accessSeconds,
      refresh_token: refreshToken,
      scope,
    };
  } catch (error) {
    await db.query("rollback");
    throw error;
  } finally {
    db.release();
  }
}

export async function accountForToken(token: string, resource: string) {
  const { rows: [record] } = await getDatabasePool().query<{ binding: AccountBinding }>(
    `select binding from ${table}
     where digest = $1 and kind = 'access' and expires_at > now() and binding->>'resource' = $2
       and coalesce(binding->>'issuer', $3) = $3 and coalesce(binding->>'clientId', $4) = $4`,
    [digest(token), resource, new URL(resource).origin, CHATGPT_CLIENT],
  );
  const account = record && await activeAccount(record.binding);
  return account ? { account, scopes: record.binding.scopes ?? [SCOPE] } : null;
}
