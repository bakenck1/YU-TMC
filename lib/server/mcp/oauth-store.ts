import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { getDatabasePool } from "@/lib/db/client";
import { getApplicationServices } from "@/lib/server/application";
import { SCOPE } from "./config";

const table = "yu_inventory.mcp_credentials";
const accessSeconds = 600;
const refreshSeconds = 30 * 24 * 60 * 60;

export interface AccountBinding {
  subject: string;
  accountId: string;
  sessionVersion: number;
  resource: string;
  offline: boolean;
  refreshUntil?: number;
}

interface CodeBinding extends AccountBinding {
  challenge: string;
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
    [digest(attemptId), digest(code), binding],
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
  const conditions = `digest = $1 and kind = $2 and expires_at > now()
    and binding->>'resource' = $3 and (kind = 'refresh' or binding->>'challenge' = $4)`;
  const values = [digest(input.credential), input.kind, input.resource, input.challenge];
  const { rows: [candidate] } = await pool.query<{ binding: CodeBinding }>(
    `select binding from ${table} where ${conditions}`, values,
  );
  if (!candidate || !(await activeAccount(candidate.binding))) return null;

  const db = await pool.connect();
  try {
    await db.query("begin");
    const { rows: [record] } = await db.query<{ binding: CodeBinding }>(
      `delete from ${table} where ${conditions} returning binding`, values,
    );
    if (!record) {
      await db.query("rollback");
      return null;
    }

    const { subject, accountId, sessionVersion, resource, offline } = record.binding;
    const refreshUntil = record.binding.refreshUntil ?? Date.now() + refreshSeconds * 1000;
    const binding = { subject, accountId, sessionVersion, resource, offline, refreshUntil };
    const accessToken = randomCredential();
    await db.query(
      `insert into ${table} (digest, kind, binding, expires_at)
       values ($1, 'access', $2, now() + $3 * interval '1 second')`,
      [digest(accessToken), binding, accessSeconds],
    );

    let refreshToken: string | undefined;
    if (offline && refreshUntil > Date.now()) {
      refreshToken = randomCredential();
      await db.query(
        `insert into ${table} (digest, kind, binding, expires_at)
         values ($1, 'refresh', $2, $3)`,
        [digest(refreshToken), binding, new Date(refreshUntil)],
      );
    }

    await db.query("commit");
    return {
      token_type: "Bearer",
      access_token: accessToken,
      expires_in: accessSeconds,
      refresh_token: refreshToken,
      scope: offline ? `${SCOPE} offline_access` : SCOPE,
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
     where digest = $1 and kind = 'access' and expires_at > now() and binding->>'resource' = $2`,
    [digest(token), resource],
  );
  return record ? activeAccount(record.binding) : null;
}
