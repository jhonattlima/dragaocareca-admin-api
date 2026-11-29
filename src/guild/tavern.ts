import { birthdayClock } from "./birthdays";
import { creditGuildXp, reconcileGuildJourney } from "./progression";
import {
  createHmac,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { GuildAuthError, guildDigest, type GuildPrincipal } from "./auth";
import { guildConsolidationReady } from "../database/migrations/guild-consolidation";
import { mutateGuild } from "./transactions";
import { tavernCharacterIds } from "./tavern-characters";
import { discoverScrolls } from "./events";
const token = () => randomBytes(32).toString("base64url");
function ready(db: DatabaseSync) {
  if (!guildConsolidationReady(db))
    throw new GuildAuthError("tavern_not_provisioned", 503);
}
function fresh(
  db: DatabaseSync,
  memberId: string,
  sessionId: string,
  now: number,
) {
  const p = db
    .prepare(
      "SELECT m.* FROM guild_members m JOIN guild_sessions s ON s.member_id=m.id WHERE m.id=? AND s.id=? AND s.revoked_at IS NULL AND s.expires_at>? AND m.status='active' AND m.role!='pending'",
    )
    .get(memberId, sessionId, new Date(now).toISOString());
  if (!p) throw new GuildAuthError("member_session_expired", 401);
  if (
    !tavernCharacterIds.includes(
      String(p.tavern_character) as (typeof tavernCharacterIds)[number],
    )
  )
    throw new GuildAuthError("tavern_character_unavailable", 403);
  return p;
}
export function issueTavernTicket(
  db: DatabaseSync,
  p: GuildPrincipal,
  now = Date.now(),
) {
  ready(db);
  return mutateGuild(db, () => {
    fresh(db, p.id, p.sessionId, now);
    const at = new Date(now).toISOString();
    db.prepare("DELETE FROM guild_tavern_access WHERE expires_at<?").run(at);
    if (
      Number(
        db
          .prepare(
            "SELECT count(*) n FROM guild_tavern_access WHERE kind='ticket' AND member_id=? AND used_at IS NULL",
          )
          .get(p.id)!.n,
      ) >= 10
    )
      throw new GuildAuthError("login_rate_limited", 429);
    const ticket = token();
    db.prepare(
      "INSERT INTO guild_tavern_access(kind,token_hash,member_id,session_id,expires_at) VALUES('ticket',?,?,?,?)",
    ).run(
      guildDigest(ticket),
      p.id,
      p.sessionId,
      new Date(now + 60000).toISOString(),
    );
    return { ticket, expiresAt: new Date(now + 60000).toISOString() };
  });
}
export function redeemTavernTicket(
  db: DatabaseSync,
  input: unknown,
  now = Date.now(),
) {
  ready(db);
  const value = z
    .object({ ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })
    .strict()
    .parse(input);
  return mutateGuild(db, () => {
    const row = db
      .prepare(
        "SELECT * FROM guild_tavern_access WHERE kind='ticket' AND token_hash=? AND used_at IS NULL AND expires_at>?",
      )
      .get(guildDigest(value.ticket), new Date(now).toISOString());
    if (!row) throw new GuildAuthError("invalid_tavern_ticket", 401);
    const p = fresh(db, String(row.member_id), String(row.session_id), now);
    db.prepare(
      "UPDATE guild_tavern_access SET used_at=? WHERE kind='ticket' AND token_hash=?",
    ).run(new Date(now).toISOString(), guildDigest(value.ticket));
    const connection = token();
    db.prepare(
      "INSERT INTO guild_tavern_access(kind,token_hash,member_id,session_id,expires_at) VALUES('connection',?,?,?,?)",
    ).run(
      guildDigest(connection),
      p.id,
      row.session_id,
      new Date(now + 12 * 3600000).toISOString(),
    );
    return {
      connection,
      traveler: {
        id: String(p.id),
        characterId: String(p.tavern_character),
        canPreview:
          p.role === "admin" &&
          (Boolean(p.tavern_master) ||
            String(p.id) ===
              (
                process.env.GUILD_TAVERN_MASTER_ID ??
                process.env.TAVERNA_MASTER_ID
              )?.trim()),
        name: String(p.character_name || p.display_name).slice(0, 60),
        species: String(p.species || "").slice(0, 40),
        className: String(p.class_name || "").slice(0, 40),
        emblem: String(p.emblem || "").slice(0, 24),
        level: Math.min(99, Math.max(0, Number(p.level) || 0)),
      },
    };
  });
}
export function tavernDiscovery(
  db: DatabaseSync,
  input: unknown,
  now = Date.now(),
) {
  ready(db);
  const value = z
      .object({
        connection: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
        object: z.string().min(1).max(128),
      })
      .strict()
      .parse(input),
    row = db
      .prepare(
        "SELECT * FROM guild_tavern_access WHERE kind='connection' AND token_hash=? AND expires_at>?",
      )
      .get(guildDigest(value.connection), new Date(now).toISOString());
  if (!row) throw new GuildAuthError("invalid_tavern_connection", 401);
  const p = fresh(db, String(row.member_id), String(row.session_id), now);
  return { finds: discoverScrolls(db, String(p.id), value.object, now) };
}
export function verifyTavernIngress(
  db: DatabaseSync,
  secret: string,
  method: string,
  path: string,
  body: unknown,
  headers: { timestamp?: string; nonce?: string; signature?: string },
  now = Date.now(),
) {
  ready(db);
  if (secret.length < 32)
    throw new GuildAuthError("tavern_not_configured", 503);
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    !headers.timestamp ||
    !/^\d{13}$/.test(headers.timestamp) ||
    Math.abs(now - Number(headers.timestamp)) > 60000 ||
    !headers.nonce ||
    !/^[A-Za-z0-9_-]{22,64}$/.test(headers.nonce) ||
    !headers.signature ||
    !/^[a-f0-9]{64}$/.test(headers.signature)
  )
    throw new GuildAuthError("invalid_tavern_signature", 401);
  const digest = createHash("sha256")
      .update(JSON.stringify(body))
      .digest("hex"),
    expected = createHmac("sha256", secret)
      .update(
        [headers.timestamp, headers.nonce, method, path, digest].join("\n"),
      )
      .digest(),
    received = Buffer.from(headers.signature, "hex");
  if (!timingSafeEqual(expected, received))
    throw new GuildAuthError("invalid_tavern_signature", 401);
  mutateGuild(db, () => {
    db.prepare(
      "DELETE FROM guild_tavern_ingress_nonces WHERE expires_at<?",
    ).run(new Date(now).toISOString());
    const inserted = db
      .prepare(
        "INSERT INTO guild_tavern_ingress_nonces(nonce,expires_at) VALUES(?,?) ON CONFLICT(nonce) DO NOTHING",
      )
      .run(headers.nonce!, new Date(now + 120000).toISOString());
    if (!inserted.changes)
      throw new GuildAuthError("tavern_request_replayed", 409);
  });
}

/** Source behavior: unlimited cuddles, with only the first Brasília-day cuddle paying one XP. */
export function cuddleGuildBebeholder(
  db: DatabaseSync,
  p: GuildPrincipal,
  now = Date.now(),
) {
  ready(db);
  if (p.status !== "active" || p.role === "pending")
    throw new GuildAuthError("membership_pending", 403);
  return mutateGuild(db, () => {
    const key = "bebeholder@" + birthdayClock(new Date(now)).day;
    const grant = creditGuildXp(db, {
      memberId: p.id,
      eventKey: key,
      xp: 1,
      score: 1,
      total: 1,
      domain: "community",
      type: "tavern-cuddle",
      sourceId: key,
    });
    if (grant.inserted) reconcileGuildJourney(db, p.id);
    return { already: !grant.inserted, xp: grant.inserted ? 1 : 0 };
  });
}
