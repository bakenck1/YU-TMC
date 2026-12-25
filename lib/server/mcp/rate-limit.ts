import "server-only";

import { consumeDurableRateLimit, getClientIp, InMemoryRateLimiter } from "@/lib/security/rate-limiter";

const minute = 60_000;

export function consumeMcpRateLimit(
  request: Request,
  kind: "oauth" | "token" | "anonymous" | "account",
  accountId?: string,
) {
  const limits = { oauth: 120, token: 180, anonymous: 180, account: 240 };
  const options = {
    namespace: `mcp-${kind}-v1`,
    limit: limits[kind],
    windowMs: minute,
  };
  const key = accountId ?? getClientIp(request);
  return process.env.NODE_ENV === "test"
    ? Promise.resolve(new InMemoryRateLimiter(options).consume(key))
    : consumeDurableRateLimit({ ...options, key });
}
