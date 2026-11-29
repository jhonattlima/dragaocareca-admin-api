import { guildConsolidationReady } from "../database/migrations/guild-consolidation";
import {
  createHash,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  type webcrypto,
} from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import jwt from "jsonwebtoken";
import { publicFileUrl, supportMonths } from "./members";

type JsonWebKey = webcrypto.JsonWebKey & {
  kid?: string;
  use?: string;
  kty?: string;
};
type Row = Record<string, SQLInputValue>;
export type GuildProvider = "telegram" | "google";
export type GuildAuthSettings = {
  allowedOrigins: string[];
  sessionSeconds: number;
  telegram: { clientId: string; clientSecret: string };
  google: { clientId: string; clientSecret: string };
};
export type GuildPrincipal = {
  id: string;
  role: string;
  status: string;
  sessionId: string;
};
export class GuildAuthError extends Error {
  constructor(
    public readonly code: string,
    public readonly status = 401,
  ) {
    super(code);
  }
}
export const guildDigest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const id = () => randomBytes(8).toString("hex").slice(0, 15);
const same = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const issuers = {
  telegram: "https://oauth.telegram.org",
  google: "https://accounts.google.com",
};
const authorization = {
  telegram: "https://oauth.telegram.org/auth",
  google: "https://accounts.google.com/o/oauth2/v2/auth",
};
const tokenEndpoints = {
  telegram: "https://oauth.telegram.org/token",
  google: "https://oauth2.googleapis.com/token",
};
const jwksEndpoints = {
  telegram: "https://oauth.telegram.org/.well-known/jwks.json",
  google: "https://www.googleapis.com/oauth2/v3/certs",
};
const jwksCache = new Map<string, { until: number; keys: JsonWebKey[] }>();
const object = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === "object" && !Array.isArray(v);

export function enabledGuildProviders(settings: GuildAuthSettings) {
  return (["telegram", "google"] as const).filter((key) =>
    Boolean(settings[key].clientId && settings[key].clientSecret),
  );
}
export function startGuildOidc(
  db: DatabaseSync,
  settings: GuildAuthSettings,
  input: {
    provider: GuildProvider;
    redirectUri: string;
    codeChallenge: string;
  },
) {
  if (!enabledGuildProviders(settings).includes(input.provider))
    throw new GuildAuthError("provider_unavailable", 503);
  const redirect = new URL(input.redirectUri);
  const expectedPath =
    input.provider === "telegram"
      ? "/auth/telegram/callback"
      : "/auth/callback";
  if (
    !settings.allowedOrigins.includes(redirect.origin) ||
    redirect.pathname !== expectedPath ||
    redirect.username ||
    redirect.password ||
    redirect.search ||
    redirect.hash
  )
    throw new GuildAuthError("invalid_callback", 400);
  if (!/^[A-Za-z0-9_-]{43}$/.test(input.codeChallenge))
    throw new GuildAuthError("invalid_pkce", 400);
  const state = randomBytes(32).toString("base64url"),
    nonce = randomBytes(32).toString("base64url"),
    flowId = id();
  const created = new Date(),
    expires = new Date(created.getTime() + 600000);
  db.prepare(
    "INSERT INTO guild_oauth_flows(id,provider,state_hash,nonce_hash,pkce_challenge,redirect_uri,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?)",
  ).run(
    flowId,
    input.provider,
    guildDigest(state),
    guildDigest(nonce),
    input.codeChallenge,
    redirect.href,
    created.toISOString(),
    expires.toISOString(),
  );
  db.prepare(
    "DELETE FROM guild_oauth_flows WHERE id IN (SELECT id FROM guild_oauth_flows WHERE expires_at<? LIMIT 1000)",
  ).run(new Date(created.getTime() - 86400000).toISOString());
  const url = new URL(authorization[input.provider]);
  const scope =
    input.provider === "telegram"
      ? "openid profile phone"
      : "openid email profile";
  for (const [key, value] of Object.entries({
    client_id: settings[input.provider].clientId,
    redirect_uri: redirect.href,
    response_type: "code",
    scope,
    state,
    nonce,
    code_challenge: input.codeChallenge,
    code_challenge_method: "S256",
  }))
    url.searchParams.set(key, value);
  return {
    flowId,
    state,
    authorizationUrl: url.href,
    expiresAt: expires.toISOString(),
  };
}

async function verifyProviderToken(
  provider: GuildProvider,
  token: string,
  settings: GuildAuthSettings,
  expectedNonceHash: string,
  request: typeof fetch,
) {
  if (token.length > 32768) throw new GuildAuthError("invalid_provider_token");
  const decoded = jwt.decode(token, { complete: true });
  if (
    !decoded ||
    decoded.header.alg !== "RS256" ||
    typeof decoded.header.kid !== "string"
  )
    throw new GuildAuthError("invalid_provider_token");
  const cacheKey = provider;
  let keys = jwksCache.get(cacheKey);
  if (!keys || keys.until < Date.now() || request !== fetch) {
    const response = await request(jwksEndpoints[provider], {
      signal: AbortSignal.timeout(10000),
      redirect: "error",
    });
    if (!response.ok) throw new GuildAuthError("provider_unavailable", 503);
    const payload: unknown = await response.json();
    if (
      !object(payload) ||
      !Array.isArray(payload.keys) ||
      payload.keys.length > 32
    )
      throw new GuildAuthError("invalid_provider_keys");
    keys = { until: Date.now() + 300000, keys: payload.keys as JsonWebKey[] };
    if (request === fetch) jwksCache.set(cacheKey, keys);
  }
  const jwk = keys.keys.find(
    (k) =>
      k &&
      typeof k === "object" &&
      k.kid === decoded.header.kid &&
      k.kty === "RSA" &&
      (!k.use || k.use === "sig"),
  );
  if (!jwk) throw new GuildAuthError("invalid_provider_token");
  let claims: jwt.JwtPayload | string;
  try {
    claims = jwt.verify(token, createPublicKey({ key: jwk, format: "jwk" }), {
      algorithms: ["RS256"],
      issuer: issuers[provider],
      audience: settings[provider].clientId,
      clockTolerance: 30,
    });
  } catch {
    throw new GuildAuthError("invalid_provider_token");
  }
  if (
    typeof claims === "string" ||
    typeof claims.sub !== "string" ||
    typeof claims.exp !== "number" ||
    typeof claims.iat !== "number" ||
    claims.iat > Date.now() / 1000 + 30 ||
    typeof claims.nonce !== "string" ||
    !same(guildDigest(claims.nonce), expectedNonceHash) ||
    (claims.azp !== undefined && claims.azp !== settings[provider].clientId)
  )
    throw new GuildAuthError("invalid_provider_token");
  return claims;
}
function phoneVariants(value: string) {
  const digits = value.replace(/\D/g, "");
  if (!/^[1-9]\d{9,14}$/.test(digits)) return [];
  const normalized = "+" + digits,
    result = [normalized];
  let match = /^\+55(\d{2})([6-9]\d{7})$/.exec(normalized);
  if (match) result.push("+55" + match[1] + "9" + match[2]);
  match = /^\+55(\d{2})9([6-9]\d{7})$/.exec(normalized);
  if (match) result.push("+55" + match[1] + match[2]);
  return result;
}
export function issueGuildSession(
  db: DatabaseSync,
  memberId: string,
  settings: GuildAuthSettings,
) {
  const member = db
    .prepare("SELECT id,status,role FROM guild_members WHERE id=?")
    .get(memberId);
  if (!member || member.status !== "active")
    throw new GuildAuthError("member_unavailable", 403);
  const token = "guild_" + randomBytes(32).toString("base64url");
  const created = new Date(),
    expires = new Date(created.getTime() + settings.sessionSeconds * 1000);
  db.prepare(
    "INSERT INTO guild_sessions(id,member_id,token_hash,created_at,expires_at) VALUES(?,?,?,?,?)",
  ).run(
    id(),
    memberId,
    guildDigest(token),
    created.toISOString(),
    expires.toISOString(),
  );
  return { token, expiresAt: expires.toISOString() };
}
export async function finishGuildOidc(
  db: DatabaseSync,
  settings: GuildAuthSettings,
  input: { flowId: string; state: string; code: string; verifier: string },
  request: typeof fetch = fetch,
  authorization?: string,
) {
  const flow = db
    .prepare("SELECT * FROM guild_oauth_flows WHERE id=?")
    .get(input.flowId) as Row | undefined;
  if (
    !flow ||
    flow.claimed_at ||
    String(flow.expires_at) <= new Date().toISOString() ||
    !same(String(flow.state_hash), guildDigest(input.state))
  )
    throw new GuildAuthError("invalid_login_flow", 400);
  const linking = guildConsolidationReady(db)
    ? db
        .prepare(
          "SELECT link_member_id AS member_id,link_session_id AS session_id FROM guild_oauth_flows WHERE id=? AND link_member_id IS NOT NULL",
        )
        .get(input.flowId)
    : db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='guild_oauth_links'",
          )
          .get()
      ? db
          .prepare(
            "SELECT member_id,session_id FROM guild_oauth_links WHERE flow_id=?",
          )
          .get(input.flowId)
      : undefined;
  const verifyLink = () => {
    if (!linking) return;
    const current = authenticateGuildSession(db, authorization);
    if (
      current.id !== linking.member_id ||
      current.sessionId !== linking.session_id ||
      current.role === "pending"
    )
      throw new GuildAuthError("invalid_account_link", 403);
  };
  verifyLink();
  const challenge = createHash("sha256")
    .update(input.verifier)
    .digest("base64url");
  if (
    !/^[A-Za-z0-9._~-]{43,128}$/.test(input.verifier) ||
    !same(challenge, String(flow.pkce_challenge))
  )
    throw new GuildAuthError("invalid_pkce", 400);
  const claimed = db
    .prepare(
      "UPDATE guild_oauth_flows SET claimed_at=? WHERE id=? AND claimed_at IS NULL AND expires_at>?",
    )
    .run(new Date().toISOString(), input.flowId, new Date().toISOString());
  if (Number(claimed.changes) !== 1)
    throw new GuildAuthError("invalid_login_flow", 400);
  const provider = String(flow.provider) as GuildProvider;
  if (!enabledGuildProviders(settings).includes(provider))
    throw new GuildAuthError("provider_unavailable", 503);
  const parameters = new URLSearchParams({
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: String(flow.redirect_uri),
    client_id: settings[provider].clientId,
    code_verifier: input.verifier,
  });
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
  };
  if (provider === "telegram")
    headers.Authorization =
      "Basic " +
      Buffer.from(
        settings.telegram.clientId + ":" + settings.telegram.clientSecret,
      ).toString("base64");
  else parameters.set("client_secret", settings.google.clientSecret);
  const response = await request(tokenEndpoints[provider], {
    method: "POST",
    headers,
    body: parameters,
    signal: AbortSignal.timeout(10000),
    redirect: "error",
  });
  if (!response.ok) throw new GuildAuthError("provider_exchange_failed", 400);
  const payload: unknown = await response.json();
  if (!object(payload) || typeof payload.id_token !== "string")
    throw new GuildAuthError("invalid_provider_token");
  const claims = await verifyProviderToken(
    provider,
    payload.id_token,
    settings,
    String(flow.nonce_hash),
    request,
  );
  if (
    provider === "telegram" &&
    (claims.phone_number_verified !== true ||
      typeof claims.phone_number !== "string" ||
      !phoneVariants(claims.phone_number).length)
  )
    throw new GuildAuthError("verified_phone_required", 403);
  if (
    provider === "google" &&
    (claims.email_verified !== true ||
      typeof claims.email !== "string" ||
      claims.email.length > 254 ||
      !/^\S+@\S+\.\S+$/.test(claims.email))
  )
    throw new GuildAuthError("verified_email_required", 403);
  db.exec("BEGIN IMMEDIATE");
  try {
    let memberId = db
      .prepare(
        "SELECT member_id FROM guild_identities WHERE provider=? AND subject=?",
      )
      .get(provider, claims.sub!)?.member_id;
    if (linking) {
      verifyLink();
      if (memberId && memberId !== linking.member_id)
        throw new GuildAuthError("identity_already_linked", 409);
      const other = db
        .prepare(
          "SELECT subject FROM guild_identities WHERE member_id=? AND provider=?",
        )
        .get(linking.member_id, provider);
      if (other && other.subject !== claims.sub)
        throw new GuildAuthError("provider_already_linked", 409);
      if (!memberId)
        db.prepare(
          "INSERT INTO guild_identities(id,member_id,provider,subject,verified_at) VALUES(?,?,?,?,?)",
        ).run(
          id(),
          linking.member_id,
          provider,
          claims.sub!,
          new Date().toISOString(),
        );
      memberId = linking.member_id;
    }
    if (!memberId) {
      let candidates: string[] = [];
      if (provider === "telegram") {
        if (
          claims.phone_number_verified !== true ||
          typeof claims.phone_number !== "string"
        )
          throw new GuildAuthError("verified_phone_required", 403);
        const phones = phoneVariants(claims.phone_number);
        if (!phones.length)
          throw new GuildAuthError("verified_phone_required", 403);
        candidates = db
          .prepare(
            `SELECT DISTINCT member_id FROM guild_member_contacts WHERE kind='phone' AND normalized_value IN (${phones.map(() => "?").join(",")})`,
          )
          .all(...phones)
          .map((r) => String(r.member_id));
      } else {
        if (claims.email_verified !== true || typeof claims.email !== "string")
          throw new GuildAuthError("verified_email_required", 403);
        const email = claims.email.trim().toLowerCase();
        candidates = db
          .prepare(
            "SELECT DISTINCT member_id FROM guild_member_contacts WHERE kind='email' AND normalized_value=?",
          )
          .all(email)
          .map((r) => String(r.member_id));
        if (!candidates.length) {
          const member = id();
          db.prepare(
            "INSERT INTO guild_members(id,display_name,slug,role,status) VALUES(?,?,?,'pending','active')",
          ).run(
            member,
            typeof claims.name === "string"
              ? claims.name.slice(0, 80)
              : "Novo membro",
            "pending-" + member,
          );
          db.prepare(
            "INSERT INTO guild_member_contacts(id,member_id,kind,normalized_value,purpose,verified_at) VALUES(?,?,'email',?,'login-contact',?)",
          ).run(id(), member, email, new Date().toISOString());
          candidates = [member];
        }
      }
      if (candidates.length !== 1)
        throw new GuildAuthError(
          candidates.length ? "ambiguous_contact" : "member_not_registered",
          candidates.length ? 409 : 404,
        );
      memberId = candidates[0]!;
      const member = db
        .prepare("SELECT status FROM guild_members WHERE id=?")
        .get(memberId);
      if (member?.status !== "active")
        throw new GuildAuthError("member_unavailable", 403);
      db.prepare(
        "INSERT INTO guild_identities(id,member_id,provider,subject,verified_at) VALUES(?,?,?,?,?)",
      ).run(id(), memberId, provider, claims.sub!, new Date().toISOString());
    }
    if (provider === "telegram") {
      const variants = phoneVariants(String(claims.phone_number));
      db.prepare(
        `UPDATE guild_member_contacts SET verified_at=COALESCE(verified_at,?) WHERE member_id=? AND kind='phone' AND normalized_value IN (${variants.map(() => "?").join(",")})`,
      ).run(new Date().toISOString(), String(memberId), ...variants);
    } else {
      db.prepare(
        "UPDATE guild_member_contacts SET verified_at=COALESCE(verified_at,?) WHERE member_id=? AND kind='email' AND normalized_value=?",
      ).run(
        new Date().toISOString(),
        String(memberId),
        String(claims.email).trim().toLowerCase(),
      );
    }
    const result = issueGuildSession(db, String(memberId), settings);
    const record = ownGuildProfile(db, String(memberId));
    db.exec("COMMIT");
    return { ...result, record };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
export function authenticateGuildSession(
  db: DatabaseSync,
  authorization: string | undefined,
): GuildPrincipal {
  const match = /^Bearer (guild_[A-Za-z0-9_-]{43})$/.exec(authorization ?? "");
  if (!match) throw new GuildAuthError("member_authentication_required");
  const row = db
    .prepare(
      "SELECT m.id,m.role,m.status,s.id AS session_id FROM guild_sessions s JOIN guild_members m ON m.id=s.member_id WHERE s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at>?",
    )
    .get(guildDigest(match[1]!), new Date().toISOString());
  if (!row || row.status !== "active")
    throw new GuildAuthError("member_session_expired");
  return {
    id: String(row.id),
    role: String(row.role),
    status: String(row.status),
    sessionId: String(row.session_id),
  };
}
export function ownGuildProfile(db: DatabaseSync, memberId: string) {
  const member = db
    .prepare("SELECT * FROM guild_members WHERE id=?")
    .get(memberId);
  if (!member) throw new GuildAuthError("member_unavailable", 404);
  const contacts = db
    .prepare(
      "SELECT kind,normalized_value,purpose,verified_at FROM guild_member_contacts WHERE member_id=? ORDER BY id",
    )
    .all(memberId);
  const email =
    contacts.find((c) => c.kind === "email" && c.purpose === "login-contact")
      ?.normalized_value ?? "";
  const contactEmail =
    contacts.find((c) => c.kind === "email" && c.purpose === "contact")
      ?.normalized_value ?? "";
  const phone =
    contacts.find((c) => c.kind === "phone")?.normalized_value ?? "";
  const periods = db
    .prepare(
      "SELECT start_date,end_date FROM guild_support_periods WHERE member_id=?",
    )
    .all(memberId);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const today = ["year", "month", "day"]
    .map((t) => parts.find((p) => p.type === t)!.value)
    .join("-");
  const abilities =
    typeof member.abilities === "string" ? JSON.parse(member.abilities) : [];
  if (abilities !== null && !Array.isArray(abilities))
    throw new GuildAuthError("invalid_profile_state", 409);
  return {
    ...member,
    is_host: Boolean(member.is_host),
    sheet_sealed: Boolean(member.sheet_sealed),
    tavern_master: Boolean(member.tavern_master),
    birthday_hidden: Boolean(member.birthday_hidden),
    id: String(member.id),
    role: String(member.role),
    status: String(member.status),
    abilities: abilities ?? [],
    email: String(email),
    contact_email: String(contactEmail),
    phone: String(phone),
    account_linked: Boolean(
      db
        .prepare(
          "SELECT 1 FROM guild_identities WHERE member_id=? AND provider='google'",
        )
        .get(memberId),
    ),
    support_months:
      Number(member.support_months_prior) +
      supportMonths(
        periods.map((p) => ({
          start_date: String(p.start_date),
          end_date: p.end_date ? String(p.end_date) : null,
        })),
        today,
      ),
    avatar_url: publicFileUrl(member.avatar_file_id, member.avatar_url),
  };
}

/** An existing approved session plus provider proof is required to attach another identity. */
export function startGuildAccountLink(
  db: DatabaseSync,
  settings: GuildAuthSettings,
  principal: GuildPrincipal,
  input: {
    provider: GuildProvider;
    redirectUri: string;
    codeChallenge: string;
  },
) {
  if (!guildConsolidationReady(db))
    throw new GuildAuthError("account_link_not_provisioned", 503);
  if (principal.status !== "active" || principal.role === "pending")
    throw new GuildAuthError("membership_pending", 403);
  if (
    db
      .prepare(
        "SELECT 1 FROM guild_identities WHERE member_id=? AND provider=?",
      )
      .get(principal.id, input.provider)
  )
    throw new GuildAuthError("provider_already_linked", 409);
  db.exec("BEGIN IMMEDIATE");
  try {
    if (
      Number(
        db
          .prepare(
            "SELECT count(*) n FROM guild_oauth_flows WHERE link_member_id=? AND claimed_at IS NULL AND expires_at>?",
          )
          .get(principal.id, new Date().toISOString())!.n,
      ) >= 5
    )
      throw new GuildAuthError("login_rate_limited", 429);
    const result = startGuildOidc(db, settings, input);
    db.prepare(
      "UPDATE guild_oauth_flows SET link_member_id=?,link_session_id=? WHERE id=?",
    ).run(principal.id, principal.sessionId, result.flowId);
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
