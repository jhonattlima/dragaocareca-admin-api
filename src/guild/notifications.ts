import { randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { config } from "../config/env";
import { GuildAuthError, type GuildPrincipal } from "./auth";
import { guildId, mutateGuild } from "./transactions";

const messages = [
  ["Sua próxima aventura cabe em alguns minutos", "Tem uma missão esperando por você. Que tal começar com uma fruta?"],
  ["Tiamat guardou seu lugar na Guilda", "Uma fruta, um desafio ou uma palavra: escolha sua pequena aventura de hoje."],
  ["Ainda dá tempo de ganhar XP hoje", "O quadro da Guilda continua aberto. Passe por lá e escolha sua missão."],
  ["Uma pausa para cuidar do aventureiro", "Sua fruta de hoje pode render 5 XP. Registre a foto e siga a jornada."],
] as const;

const subscriptionSchema = z.object({
  endpoint: z.string().url().max(2048),
  // PushSubscription.toJSON() includes this optional browser metadata. Delivery
  // persists only endpoint/keys; do not treat it as authority for expiry.
  expirationTime: z.number().finite().min(0).max(Number.MAX_SAFE_INTEGER).nullable().optional(),
  keys: z.object({
    p256dh: z.string().regex(/^[-_A-Za-z0-9]{80,100}$/),
    auth: z.string().regex(/^[-_A-Za-z0-9]{20,30}$/),
  }).strict(),
}).strict().transform(({ endpoint, keys }) => ({ endpoint, keys }));

const preferenceSchema = z.object({
  enabled: z.boolean().optional(),
  read: z.literal(true).optional(),
  unsubscribe: z.string().url().max(2048).optional(),
  subscription: subscriptionSchema.optional(),
  origin: z.string().max(255).optional(),
}).strict().refine((value) => Object.keys(value).some((key) => key !== "origin"), "empty update");

function saoClock(now = Date.now()) {
  const date = new Date(now - 3 * 60 * 60 * 1000);
  return {
    day: date.toISOString().slice(0, 10),
    md: date.toISOString().slice(5, 10),
    hour: date.getUTCHours(),
  };
}

function exactAllowedOrigin(value: unknown) {
  if (typeof value !== "string" || !config.guild.allowedOrigins.includes(value))
    throw new GuildAuthError("notification_origin_not_allowed", 403);
  return value;
}

function allowedPushEndpoint(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash)
    return false;
  const host = url.hostname.toLowerCase();
  return host === "fcm.googleapis.com" ||
    host === "updates.push.services.mozilla.com" ||
    host === "push.apple.com" || host.endsWith(".push.apple.com") ||
    host === "notify.windows.com" || host.endsWith(".notify.windows.com");
}

function activeMember(db: DatabaseSync, id: string) {
  return db.prepare("SELECT 1 FROM guild_members WHERE id=? AND status='active'").get(id);
}

export function getGuildNotifications(db: DatabaseSync, principal: GuildPrincipal) {
  if (!activeMember(db, principal.id)) throw new GuildAuthError("member_unavailable", 403);
  const preference = db.prepare("SELECT enabled FROM guild_reminder_preferences WHERE member_id=?").get(principal.id);
  return {
    enabled: preference ? Boolean(preference.enabled) : true,
    notifications: db.prepare(
      "SELECT id,title,body,read,slot,path,created_at AS at FROM guild_notifications WHERE member_id=? ORDER BY created_at DESC,id DESC LIMIT 30",
    ).all(principal.id).map((row) => ({ ...row, read: Boolean(row.read) })),
  };
}

export function updateGuildNotifications(db: DatabaseSync, principal: GuildPrincipal, input: unknown) {
  const body = preferenceSchema.parse(input);
  return mutateGuild(db, () => {
    if (!activeMember(db, principal.id)) throw new GuildAuthError("member_unavailable", 403);
    if (body.enabled !== undefined) {
      db.prepare(
        "INSERT INTO guild_reminder_preferences(id,member_id,enabled) VALUES(?,?,?) ON CONFLICT(member_id) DO UPDATE SET enabled=excluded.enabled",
      ).run(guildId(), principal.id, body.enabled ? 1 : 0);
    }
    if (body.read) db.prepare("UPDATE guild_notifications SET read=1 WHERE member_id=? AND read=0").run(principal.id);
    if (body.unsubscribe) {
      db.prepare("UPDATE guild_push_subscriptions SET invalidated_at=? WHERE endpoint=? AND member_id=?").run(
        new Date().toISOString(), body.unsubscribe, principal.id,
      );
      db.prepare(
        "UPDATE guild_push_deliveries SET status='cancelled',lease_token=NULL,lease_expires_at=NULL WHERE subscription IN (SELECT id FROM guild_push_subscriptions WHERE endpoint=? AND member_id=?) AND status IN ('pending','sending')",
      ).run(body.unsubscribe, principal.id);
    }
    if (body.subscription) {
      if (!allowedPushEndpoint(body.subscription.endpoint)) throw new GuildAuthError("invalid_push_endpoint", 400);
      const origin = exactAllowedOrigin(body.origin);
      const existing = db.prepare("SELECT id,member_id FROM guild_push_subscriptions WHERE endpoint=?").get(body.subscription.endpoint);
      const ownCount = Number(db.prepare("SELECT count(*) AS count FROM guild_push_subscriptions WHERE member_id=? AND invalidated_at IS NULL AND endpoint<>?").get(principal.id, body.subscription.endpoint)!.count);
      if (!existing && ownCount >= 5) throw new GuildAuthError("push_device_limit", 400);
      const id = existing ? String(existing.id) : guildId();
      if (existing && String(existing.member_id) !== principal.id) {
        db.prepare("UPDATE guild_push_deliveries SET status='cancelled',lease_token=NULL,lease_expires_at=NULL WHERE subscription=? AND status IN ('pending','sending')").run(id);
      }
      db.prepare(
        `INSERT INTO guild_push_subscriptions(id,member_id,endpoint,p256dh,auth,invalidated_at,origin,registered_at)
         VALUES(?,?,?,?,?,NULL,?,?)
         ON CONFLICT(endpoint) DO UPDATE SET member_id=excluded.member_id,p256dh=excluded.p256dh,auth=excluded.auth,invalidated_at=NULL,origin=excluded.origin,registered_at=excluded.registered_at`,
      ).run(id, principal.id, body.subscription.endpoint, body.subscription.keys.p256dh, body.subscription.keys.auth, origin, new Date().toISOString());
    }
    return { ok: true };
  });
}

function addNotification(db: DatabaseSync, memberId: string, slot: string, title: string, body: string, path = "/quests") {
  db.prepare(
    "INSERT OR IGNORE INTO guild_notifications(id,member_id,slot,title,body,path) VALUES(?,?,?,?,?,?)",
  ).run(guildId(), memberId, slot, title, body, path);
  return Number(db.prepare("SELECT changes() AS n").get()!.n);
}

export function generateGuildScheduledNotifications(db: DatabaseSync, now = Date.now()) {
  const at = saoClock(now);
  return mutateGuild(db, () => {
    let created = 0;
    const members = db.prepare("SELECT id,role FROM guild_members WHERE status='active'").all();
    const birthdays = db.prepare(
      "SELECT COALESCE(NULLIF(character_name,''),display_name) AS name FROM guild_members WHERE status='active' AND role<>'pending' AND birthday_hidden=0 AND birthday_md=? ORDER BY display_name,id",
    ).all(at.md).map((row) => String(row.name));
    for (const member of members) {
      const memberId = String(member.id);
      if (at.hour >= 8 && birthdays.length) {
        created += addNotification(db, memberId, `${at.day}@08`, "Tem aniversário na Guilda!", `${birthdays.join(", ").slice(0, 220)}. Deixe uma mensagem de parabéns no mural.`, "/aniversarios");
      }
      if (String(member.role) === "pending") continue;
      const pref = db.prepare("SELECT enabled FROM guild_reminder_preferences WHERE member_id=?").get(memberId);
      if (pref && !Boolean(pref.enabled)) continue;
      const finished = Number(db.prepare(
        "SELECT count(DISTINCT game) AS n FROM guild_game_plays WHERE member_id=? AND day=? AND finished=1 AND game IN ('palavra','desafio')",
      ).get(memberId, at.day)!.n);
      const fruit = Boolean(db.prepare("SELECT 1 FROM guild_health_submissions WHERE member_id=? AND day=? AND kind='fruit'").get(memberId, at.day));
      if (finished === 2 && fruit) continue;
      for (const hour of [10, 19]) {
        if (at.hour < hour) continue;
        const index = (Number(at.day.slice(-2)) + (hour === 19 ? 1 : 0)) % messages.length;
        const [title, body] = messages[index]!;
        created += addNotification(db, memberId, `${at.day}@${hour}`, title, body);
      }
    }
    return created;
  });
}

export function generateGuildPresenceNotifications(db: DatabaseSync, count: number, now = Date.now()) {
  if (!Number.isInteger(count) || count < 2 || count > 10_000) return 0;
  return mutateGuild(db, () => {
    const previous = db.prepare("SELECT sent_at FROM guild_tavern_notice_state WHERE key='presence'").get();
    if (previous && now - Number(previous.sent_at) < 4 * 60 * 60 * 1000) return 0;
    const day = saoClock(now).day, slot = `${day}@p${now.toString(36)}`;
    let created = 0;
    for (const row of db.prepare("SELECT id FROM guild_members WHERE status='active' AND role<>'pending'").all()) {
      created += addNotification(db, String(row.id), slot, "A Guilda está animada!", `Tem ${count} aventureiros na sede. O Tiamat guardou um lugar para você. Venha conversar!`, "/taverna");
    }
    db.prepare(
      "INSERT INTO guild_tavern_notice_state(id,key,sent_at) VALUES(?,'presence',?) ON CONFLICT(key) DO UPDATE SET sent_at=excluded.sent_at",
    ).run(guildId(), now);
    return created;
  });
}

function freshForPush(slot: string, registeredAt: string, now: number) {
  const presence = /^\d{4}-\d{2}-\d{2}@p([a-z0-9]+)$/.exec(slot);
  if (!presence && !/^\d{4}-\d{2}-\d{2}@(08|10|19)$/.test(slot)) return false;
  const scheduled = presence ? parseInt(presence[1]!, 36) : Date.parse(`${slot.slice(0, 10)}T${slot.slice(11)}:00:00-03:00`);
  const registered = Date.parse(registeredAt);
  return Number.isFinite(registered) && registered <= scheduled && now >= scheduled && now - scheduled <= 4 * 60 * 60 * 1000;
}

export function claimGuildPushDeliveries(db: DatabaseSync, limit = 50, now = Date.now()) {
  return mutateGuild(db, () => {
    const rows = db.prepare(
      `SELECT n.id AS notification_id,n.member_id,n.slot,n.title,n.body,n.path,
              s.id AS subscription_id,s.endpoint,s.p256dh,s.auth,s.registered_at,
              d.id AS delivery_id,d.status,d.lease_expires_at
       FROM guild_notifications n
       JOIN guild_push_subscriptions s ON s.member_id=n.member_id AND s.invalidated_at IS NULL
       LEFT JOIN guild_push_deliveries d ON d.notification=n.id AND d.subscription=s.id
       LEFT JOIN guild_reminder_preferences p ON p.member_id=n.member_id
       JOIN guild_members m ON m.id=n.member_id
       WHERE m.status='active' AND s.origin IS NOT NULL AND s.registered_at IS NOT NULL
         AND (n.slot LIKE '%@08' OR COALESCE(p.enabled,1)=1)
         AND (d.id IS NULL OR (d.status IN ('pending','failed','sending') AND COALESCE(d.next_attempt_at,'')<=? AND COALESCE(d.lease_expires_at,'')<=?))
       ORDER BY n.created_at,n.id,s.id LIMIT ?`,
    ).all(new Date(now).toISOString(), new Date(now).toISOString(), Math.max(1, Math.min(50, limit)));
    const jobs: unknown[] = [];
    for (const row of rows) {
      if (!freshForPush(String(row.slot), String(row.registered_at), now)) continue;
      const id = row.delivery_id ? String(row.delivery_id) : guildId();
      const lease = randomBytes(24).toString("base64url");
      db.prepare(
        `INSERT INTO guild_push_deliveries(id,notification,subscription,status,attempts,next_attempt_at,lease_expires_at,lease_token,sent)
         VALUES(?,?,?,'sending',1,NULL,?,?,0)
         ON CONFLICT(notification,subscription) DO UPDATE SET status='sending',attempts=attempts+1,lease_expires_at=excluded.lease_expires_at,lease_token=excluded.lease_token,last_error=NULL`,
      ).run(id, row.notification_id, row.subscription_id, new Date(now + 5 * 60 * 1000).toISOString(), lease);
      jobs.push({ id, lease, subscription: { endpoint: row.endpoint, keys: { auth: row.auth, p256dh: row.p256dh } }, payload: { title: row.title, body: row.body, tag: `guilda-${row.slot}`, path: row.path || "/quests" } });
    }
    return jobs;
  });
}

export function acknowledgeGuildPushDelivery(db: DatabaseSync, input: unknown, now = Date.now()) {
  const body = z.object({ id: z.string().max(128), lease: z.string().min(20).max(128), sent: z.boolean(), expired: z.boolean().default(false), error: z.string().max(500).optional() }).strict().parse(input);
  return mutateGuild(db, () => {
    const row = db.prepare("SELECT subscription,lease_token FROM guild_push_deliveries WHERE id=? AND status='sending'").get(body.id);
    if (!row || typeof row.lease_token !== "string" || row.lease_token.length !== body.lease.length || !timingSafeEqual(Buffer.from(row.lease_token), Buffer.from(body.lease)))
      throw new GuildAuthError("push_lease_mismatch", 409);
    if (body.expired) {
      db.prepare("UPDATE guild_push_subscriptions SET invalidated_at=? WHERE id=?").run(new Date(now).toISOString(), row.subscription);
      db.prepare("UPDATE guild_push_deliveries SET status='cancelled',lease_token=NULL,lease_expires_at=NULL,last_error='subscription_expired' WHERE id=?").run(body.id);
    } else if (body.sent) {
      db.prepare("UPDATE guild_push_deliveries SET status='sent',sent=1,sent_at=?,lease_token=NULL,lease_expires_at=NULL,last_error=NULL WHERE id=?").run(new Date(now).toISOString(), body.id);
    } else {
      db.prepare("UPDATE guild_push_deliveries SET status='failed',next_attempt_at=?,lease_token=NULL,lease_expires_at=NULL,last_error=? WHERE id=?").run(new Date(now + 5 * 60 * 1000).toISOString(), body.error ?? "delivery_failed", body.id);
    }
    return { ok: true };
  });
}
