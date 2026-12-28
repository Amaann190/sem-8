import { createHmac, randomUUID, timingSafeEqual } from "crypto";

/** Fallback for development and tests only. It is public, so startupChecks.ts refuses it everywhere else. */
export const DEV_SECRET = "agency-os-dev-only-secret-not-for-production";
const TOKEN_ISSUER = "agency-os";

/** Only an explicit "development" or "test" counts; an unset NODE_ENV is treated like production. */
export function isDevOrTestEnv(env: Record<string, string | undefined> = process.env): boolean {
  return env.NODE_ENV === "development" || env.NODE_ENV === "test";
}

/**
 * JWT_SECRET is mandatory except when NODE_ENV is "development" or "test".
 * Called once at server start so a misconfigured deployment refuses to boot.
 */
export function assertJwtConfigured(): void {
  getSecret();
}

function getSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (secret && secret.trim()) {
    return secret;
  }
  if (isDevOrTestEnv()) {
    return DEV_SECRET;
  }
  throw new Error(
    "JWT_SECRET environment variable is required (it may only be omitted when NODE_ENV is 'development' or 'test').",
  );
}

function parseExpirySeconds(): number {
  const envVal = (process.env.JWT_EXPIRES_IN || "15m").trim().toLowerCase();
  if (/^\d+$/.test(envVal)) {
    return parseInt(envVal, 10);
  }
  if (envVal.endsWith("h")) {
    return parseInt(envVal, 10) * 3600;
  }
  if (envVal.endsWith("d")) {
    return parseInt(envVal, 10) * 86400;
  }
  if (envVal.endsWith("m")) {
    return parseInt(envVal, 10) * 60;
  }
  if (envVal.endsWith("s")) {
    return parseInt(envVal, 10);
  }
  return 15 * 60; // default 15 minutes
}

function base64url(input: string): string {
  return Buffer.from(input).toString("base64url");
}

function decodeBase64url(input: string): string {
  return Buffer.from(input, "base64url").toString("utf8");
}

export type TokenType = "access" | "refresh";

export interface JwtPayload {
  sub: string;
  typ: TokenType;
  tv: number;
  iat: number;
  exp: number;
  [key: string]: unknown;
}

/** Refresh tokens carry a session id (sid) and a per-rotation token id (jti). Legacy tokens have neither. */
export type RefreshTokenPayload = JwtPayload & { typ: "refresh"; jti?: string; sid?: string };

/** Default token version; matches the users.token_version column default. */
const DEFAULT_TOKEN_VERSION = 1;

function signClaims(
  typ: TokenType,
  userId: string,
  tokenVersion: number,
  lifetimeSeconds: number,
  extra: Record<string, string> = {},
): string {
  const secret = getSecret();
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const now = Math.floor(Date.now() / 1000);
  const payload = base64url(
    JSON.stringify({
      sub: userId,
      typ,
      tv: tokenVersion,
      iss: TOKEN_ISSUER,
      iat: now,
      exp: now + lifetimeSeconds,
      ...extra,
    }),
  );
  const signature = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

/** Access token: typ "access", carries the user's tokenVersion (tv). */
export function signToken(userId: string, tokenVersion: number = DEFAULT_TOKEN_VERSION): string {
  return signClaims("access", userId, tokenVersion, parseExpirySeconds());
}

function verifyAny(token: string): JwtPayload {
  if (!token || typeof token !== "string") {
    throw new Error("Invalid token format");
  }

  const secret = getSecret();
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new Error("Invalid token structure");
  }

  const [header, payload, signature] = parts as [string, string, string];

  // 1. Verify Header algorithm & type
  let headerObj: { alg?: string; typ?: string };
  try {
    headerObj = JSON.parse(decodeBase64url(header));
  } catch {
    throw new Error("Invalid token header format");
  }

  if (headerObj.alg !== "HS256" || (headerObj.typ && headerObj.typ !== "JWT")) {
    throw new Error("Unsupported token algorithm or type");
  }

  // 2. Timing-safe signature verification via binary digest comparison
  const expectedDigestBuffer = createHmac("sha256", secret)
    .update(`${header}.${payload}`)
    .digest();

  let signatureBuffer: Buffer;
  try {
    signatureBuffer = Buffer.from(signature, "base64url");
  } catch {
    throw new Error("Invalid signature format");
  }

  if (
    signatureBuffer.length !== expectedDigestBuffer.length ||
    !timingSafeEqual(signatureBuffer, expectedDigestBuffer)
  ) {
    throw new Error("Invalid signature");
  }

  // 3. Verify Payload
  let data: JwtPayload;
  try {
    data = JSON.parse(decodeBase64url(payload)) as JwtPayload;
  } catch {
    throw new Error("Invalid token payload format");
  }

  if (!data || typeof data !== "object") {
    throw new Error("Malformed token payload structure");
  }

  if (!data.sub || typeof data.sub !== "string") {
    throw new Error("Malformed token payload structure: missing user identifier");
  }

  if (data.iss !== TOKEN_ISSUER) {
    throw new Error("Invalid token issuer");
  }

  const now = Math.floor(Date.now() / 1000);
  if (typeof data.exp !== "number" || !Number.isFinite(data.exp)) {
    throw new Error("Token has no expiry");
  }
  if (data.exp < now) {
    throw new Error("Token expired");
  }

  if (typeof data.tv !== "number" || !Number.isFinite(data.tv)) {
    throw new Error("Token is missing its version");
  }

  return data;
}

/** Verifies an ACCESS token. Refresh tokens (and anything else) are rejected. */
export function verifyToken(token: string): JwtPayload {
  const data = verifyAny(token);
  if (data.typ !== "access") {
    throw new Error("Invalid access token type");
  }
  return data;
}

function parseRefreshTokenExpirySeconds(): number {
  const envVal = (process.env.JWT_REFRESH_EXPIRES_IN || "7d").trim().toLowerCase();
  if (/^\d+$/.test(envVal)) {
    return parseInt(envVal, 10);
  }
  if (envVal.endsWith("d")) {
    return parseInt(envVal, 10) * 86400;
  }
  if (envVal.endsWith("h")) {
    return parseInt(envVal, 10) * 3600;
  }
  if (envVal.endsWith("m")) {
    return parseInt(envVal, 10) * 60;
  }
  if (envVal.endsWith("s")) {
    return parseInt(envVal, 10);
  }
  return 7 * 86400; // default 7 days
}

export interface RefreshTokenOptions {
  expiresInSeconds?: number;
  /** Unique id of this token. Generated when omitted. */
  jti?: string;
  /** Session (token family) id, constant across rotations. Generated when omitted. */
  sid?: string;
}

export function signRefreshToken(
  userId: string,
  tokenVersion: number = DEFAULT_TOKEN_VERSION,
  options: number | RefreshTokenOptions = {},
): string {
  const opts: RefreshTokenOptions = typeof options === "number" ? { expiresInSeconds: options } : options;
  return signClaims("refresh", userId, tokenVersion, opts.expiresInSeconds ?? parseRefreshTokenExpirySeconds(), {
    jti: opts.jti ?? randomUUID(),
    sid: opts.sid ?? randomUUID(),
  });
}

/** Lifetime of a refresh token in seconds (used to prune stored sessions). */
export function refreshTokenLifetimeSeconds(): number {
  return parseRefreshTokenExpirySeconds();
}

/** Verifies a REFRESH token. Access tokens (and anything else) are rejected. */
export function verifyRefreshToken(token: string): RefreshTokenPayload {
  const payload = verifyAny(token);
  if (payload.typ !== "refresh") {
    throw new Error("Invalid refresh token type");
  }
  return payload as RefreshTokenPayload;
}

/** Lifetime of the refresh cookie in milliseconds (matches the refresh token). */
export function refreshTokenMaxAgeMs(): number {
  return parseRefreshTokenExpirySeconds() * 1000;
}
