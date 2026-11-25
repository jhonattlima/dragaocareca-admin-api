import { guildAuthReady } from "../database/migrations/guild-auth";
import fs from "node:fs";
import path from "node:path";
import { config } from "../config/env";
import { listPublicGuildMembers, publicFileUrl } from "../guild/members";
import { Router, type RequestHandler } from "express";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { getDb } from "../database/sqlite";
import {
  getGuildSchemaState,
  guildTables,
  GUILD_SCHEMA_VERSION,
} from "../database/migrations/guild-foundation";
import { requireAuth } from "../middleware/auth.middleware";
import { guildGameCatalog } from "../guild/games";
import { listPublicGuildAchievements } from "../guild/achievements";
import { listGuildXpLedger } from "../guild/progression";

const pagination = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(25),
    offset: z.coerce.number().int().min(0).max(100000).default(0),
  })
  .strict();

export function createGuildRouter(
  database: () => DatabaseSync = getDb,
  adminAuth: RequestHandler = requireAuth,
) {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  // Admin authentication precedes readiness checks and all protected reads.
  router.use(
    [
      "/admin/schema",
      "/admin/games/plays",
      "/admin/achievements/awards",
      "/admin/progression/ledger",
    ],
    adminAuth,
  );
  router.use((_req, res, next) => {
    try {
      const state = getGuildSchemaState(database());
      if (state !== "ready") {
        res.status(503).json({
          code: "guild_schema_unavailable",
          message: "Guild schema has not been provisioned for this release.",
        });
        return;
      }
      next();
    } catch (error) {
      next(error);
    }
  });
  router.get("/public/games", (_req, res) => {
    const ready = guildAuthReady(database());
    res.json({
      items: guildGameCatalog.map((game) => ({
        ...game,
        playable: ready && game.playable,
      })),
      gameplayAvailable: ready,
    });
  });
  router.get("/public/achievements", (req, res) => {
    const { limit, offset } = pagination.parse(req.query);
    res.json({
      items: listPublicGuildAchievements(database(), limit, offset),
      limit,
      offset,
    });
  });
  router.get("/public/members", (req, res) => {
    const { limit, offset } = pagination.parse(req.query);
    const items = listPublicGuildMembers(database(), limit, offset);
    res.json({ items, limit, offset });
  });
  router.get("/public/films", (req, res) => {
    const { limit, offset } = pagination.parse(req.query);
    const items = database()
      .prepare(
        "SELECT id,slug,title,year,synopsis,poster_file_id,poster_url,runtime FROM guild_films ORDER BY title,id LIMIT ? OFFSET ?",
      )
      .all(limit, offset)
      .map(({ poster_file_id, ...film }) => ({
        ...film,
        poster_url: publicFileUrl(poster_file_id, film.poster_url),
      }));
    res.json({ items, limit, offset });
  });
  router.get("/public/wiki-scrolls", (req, res) => {
    const { limit, offset } = pagination.parse(req.query);
    const rows = database()
      .prepare(
        "SELECT id,scroll,released FROM guild_event_scrolls WHERE first_profile IS NOT NULL AND first_profile<>'' AND released IS NOT NULL AND json_type(released)='object' AND json_type(released,'$.title')='text' AND json_type(released,'$.body')='text' AND json_type(released,'$.author')='text' AND json_type(released,'$.discoverer')='text' AND json_type(released,'$.wiki_place')='text' AND json_type(released,'$.released_at')='text' ORDER BY created_at,id LIMIT ? OFFSET ?",
      )
      .all(limit, offset);
    const items = rows.map((row) => {
      const snapshot = JSON.parse(String(row.released)) as Record<
        string,
        unknown
      >;
      const series = /^zorespantano(\d{3})$/.exec(String(row.scroll));
      return {
        id: row.id,
        title: String(snapshot.title ?? ""),
        body: String(snapshot.body ?? ""),
        author: String(snapshot.author ?? ""),
        discoverer: String(snapshot.discoverer ?? ""),
        wiki_place: String(snapshot.wiki_place ?? ""),
        released_at: String(snapshot.released_at ?? ""),
        ...(series ? { series_order: Number(series[1]) } : {}),
      };
    });
    res.json({ items, limit, offset });
  });
  router.get("/public/files/:fileId", (req, res) => {
    const parsed = z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,128}$/)
      .safeParse(req.params.fileId);
    if (!parsed.success) {
      res.sendStatus(404);
      return;
    }
    const file = database()
      .prepare(
        "SELECT storage_key,mime_type FROM guild_files WHERE id=? AND visibility='public' AND status='ready'",
      )
      .get(parsed.data);
    if (
      !file ||
      typeof file.storage_key !== "string" ||
      path.basename(file.storage_key) !== file.storage_key
    ) {
      res.sendStatus(404);
      return;
    }
    const root = path.resolve(config.guild.storageRoot);
    const candidate = path.join(root, file.storage_key);
    if (
      !fs.existsSync(candidate) ||
      fs.lstatSync(candidate).isSymbolicLink() ||
      !fs.realpathSync(candidate).startsWith(fs.realpathSync(root) + path.sep)
    ) {
      res.sendStatus(404);
      return;
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    const type = String(file.mime_type);
    if (!["image/jpeg", "image/png", "image/webp"].includes(type)) {
      res.sendStatus(404);
      return;
    }
    res.type(type).sendFile(candidate);
  });
  router.get("/admin/schema", (_req, res) => {
    const db = database();
    const tables = guildTables.map((name) => ({
      name,
      rows: Number(
        db.prepare(`SELECT COUNT(*) AS count FROM "${name}"`).get()!.count,
      ),
    }));
    res.json({
      version: GUILD_SCHEMA_VERSION,
      tables,
      capabilities: {
        memberAuthentication: false,
        gameplay: false,
        rewards: false,
        imports: false,
      },
    });
  });
  router.get("/admin/games/plays", (req, res) => {
    const { limit, offset } = pagination.parse(req.query);
    const items = database()
      .prepare(
        "SELECT id,member_id,game,day,finished,xp,version FROM guild_game_plays ORDER BY day DESC,id LIMIT ? OFFSET ?",
      )
      .all(limit, offset);
    res.json({ items, limit, offset });
  });
  router.get("/admin/achievements/awards", (req, res) => {
    const { limit, offset } = pagination.parse(req.query);
    const items = database()
      .prepare(
        "SELECT id,member_id,achievement_id,awarded_at,awarded_by FROM guild_member_achievements ORDER BY awarded_at DESC,id LIMIT ? OFFSET ?",
      )
      .all(limit, offset);
    res.json({ items, limit, offset });
  });
  router.get("/admin/progression/ledger", (req, res) => {
    const { limit, offset } = pagination.parse(req.query);
    res.json({
      items: listGuildXpLedger(database(), limit, offset),
      limit,
      offset,
    });
  });
  return router;
}

export const guildRouter = createGuildRouter();
