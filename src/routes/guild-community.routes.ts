import { saveFilmReview, removeFilmReview } from "../guild/film-reviews";
import { previewGuildMemberMerge, mergeGuildMembers } from "../guild/member-merge";
import { guildMemberToolsReady } from "../database/migrations/guild-member-tools";
import { publicFileUrl } from "../guild/members";
import {
  getAdminMember,
  saveAdminMember,
  saveSupportPeriod,
  removeSupportPeriod,
} from "../guild/member-admin";
import multer from "multer";
import { config } from "../config/env";
import { storeGuildUpload, uploadPurposes } from "../guild/uploads";
import { Router } from "express";
import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
import { getDb } from "../database/sqlite";
import { guildMemberGuard, guildPrincipal } from "../guild/auth-middleware";
import { GuildAuthError } from "../guild/auth";
import {
  patchOwnGuildProfile,
  addOwnContactEmail,
  getGuildTop5,
  saveGuildTop5,
  removeGuildTop5,
  top5Dto,
  memberSheet,
  listMemberSheets,
} from "../guild/community";
export function createGuildCommunityRouter(
  database: () => DatabaseSync = getDb,
) {
  const router = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 1, parts: 3 },
  }).single("file");
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  router.post(
    "/admin/member-merges/preview",
    guildMemberGuard(database, "admin"),
    (req, res) => res.json(previewGuildMemberMerge(database(), guildPrincipal(res.locals), req.body)),
  );
  router.post(
    "/admin/member-merges",
    guildMemberGuard(database, "admin"),
    (req, res) => res.json(mergeGuildMembers(database(), guildPrincipal(res.locals), req.body)),
  );
  router.post(
    "/files/upload",
    guildMemberGuard(database, "session"),
    upload,
    (req, res) => {
      if (!req.file) throw new GuildAuthError("file_required", 400);
      const { purpose } = z
        .object({ purpose: z.enum(uploadPurposes) })
        .strict()
        .parse(req.body);
      res
        .status(201)
        .json(
          storeGuildUpload(
            database(),
            config.guild.storageRoot,
            guildPrincipal(res.locals),
            purpose,
            req.file.buffer,
            req.file.originalname,
            req.file.mimetype,
          ),
        );
    },
  );
  router.patch(
    "/me/profile",
    guildMemberGuard(database, "session"),
    (req, res) =>
      res.json(
        patchOwnGuildProfile(database(), guildPrincipal(res.locals), req.body),
      ),
  );
  router.post(
    "/me/contact-email",
    guildMemberGuard(database, "session"),
    (req, res) =>
      res.json(
        addOwnContactEmail(database(), guildPrincipal(res.locals), req.body),
      ),
  );
  router.get("/public/legacy-images/:kind/:record/:filename", (req, res) => {
    const { kind, record, filename } = z
      .object({
        kind: z.enum([
          "dc_profiles",
          "dc_entries",
          "dc_achievements",
          "dc_films",
        ]),
        record: z.string().regex(/^[a-z0-9]{15}$/),
        filename: z.string().regex(/^[a-zA-Z0-9_.-]{1,255}$/),
      })
      .parse(req.params);
    const sources = {
      dc_profiles: { table: "guild_members", field: "avatar_file_id" },
      dc_entries: { table: "guild_top5_entries", field: "photo_file_id" },
      dc_achievements: { table: "guild_achievements", field: "image_file_id" },
      dc_films: { table: "guild_films", field: "poster_file_id" },
    } as const;
    const source = sources[kind];
    const file = database()
      .prepare(
        `SELECT f.id FROM ${source.table} s JOIN guild_files f ON f.id=s.${source.field} WHERE s.id=? AND f.original_name=? AND f.visibility='public' AND f.status='ready'`,
      )
      .get(record, filename);
    if (!file) {
      res.sendStatus(404);
      return;
    }
    res.json({ id: String(file.id) });
  });
  router.get(
    "/admin/email-status",
    guildMemberGuard(database, "admin"),
    (_req, res) => {
      const rows = database()
        .prepare(
          "SELECT m.id,EXISTS(SELECT 1 FROM guild_member_contacts c WHERE c.member_id=m.id AND c.kind='email') AS has_email FROM guild_members m",
        )
        .all();
      res.json({
        values: Object.fromEntries(
          rows.map((row) => [String(row.id), Boolean(row.has_email)]),
        ),
      });
    },
  );
  router.get(
    "/admin/members",
    guildMemberGuard(database, "admin"),
    (req, res) => {
      const { limit, offset, tavern_character } = z
        .object({
          tavern_character: z.string().max(30).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(100),
          offset: z.coerce.number().int().min(0).max(10000).default(0),
        })
        .parse(req.query);
      const db = database(),
        visible = guildMemberToolsReady(db) ? "NOT EXISTS(SELECT 1 FROM guild_member_merges merged WHERE merged.source_id=guild_members.id)" : "1=1",
        rows = db
          .prepare(
            "SELECT id FROM guild_members WHERE "+visible+" AND (? IS NULL OR tavern_character=?) ORDER BY display_name,id LIMIT ? OFFSET ?",
          )
          .all(
            tavern_character ?? null,
            tavern_character ?? null,
            limit,
            offset,
          );
      res.json({
        items: rows.map((row) =>
          getAdminMember(db, guildPrincipal(res.locals), String(row.id)),
        ),
        limit,
        offset,
        totalItems: Number(
          db.prepare("SELECT count(*) n FROM guild_members WHERE "+visible).get()!.n,
        ),
      });
    },
  );
  router.get(
    "/admin/members/:id",
    guildMemberGuard(database, "admin"),
    (req, res) =>
      res.json(
        getAdminMember(
          database(),
          guildPrincipal(res.locals),
          String(req.params.id),
        ),
      ),
  );
  router.post(
    "/admin/members",
    guildMemberGuard(database, "admin"),
    (req, res) =>
      res
        .status(201)
        .json(
          saveAdminMember(database(), guildPrincipal(res.locals), req.body),
        ),
  );
  router.patch(
    "/admin/members/:id",
    guildMemberGuard(database, "admin"),
    (req, res) =>
      res.json(
        saveAdminMember(
          database(),
          guildPrincipal(res.locals),
          req.body,
          String(req.params.id),
        ),
      ),
  );
  router.get(
    "/support-periods",
    guildMemberGuard(database, "session"),
    (req, res) => {
      const principal = guildPrincipal(res.locals);
      const query = z
        .object({
          member_id: z.string().max(128).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(100),
          offset: z.coerce.number().int().min(0).max(10000).default(0),
        })
        .parse(req.query);
      if (principal.role !== "admin" && !query.member_id)
        query.member_id = principal.id;
      if (query.member_id !== principal.id && principal.role !== "admin")
        throw new GuildAuthError("private_history", 403);
      res.json({
        items: database()
          .prepare(
            "SELECT * FROM guild_support_periods WHERE (? IS NULL OR member_id=?) ORDER BY start_date,id LIMIT ? OFFSET ?",
          )
          .all(
            query.member_id ?? null,
            query.member_id ?? null,
            query.limit,
            query.offset,
          ),
        limit: query.limit,
        offset: query.offset,
      });
    },
  );
  router.post(
    "/support-periods",
    guildMemberGuard(database, "admin"),
    (req, res) =>
      res
        .status(201)
        .json(
          saveSupportPeriod(database(), guildPrincipal(res.locals), req.body),
        ),
  );
  router.patch(
    "/support-periods/:id",
    guildMemberGuard(database, "admin"),
    (req, res) =>
      res.json(
        saveSupportPeriod(
          database(),
          guildPrincipal(res.locals),
          req.body,
          String(req.params.id),
        ),
      ),
  );
  router.delete(
    "/support-periods/:id",
    guildMemberGuard(database, "admin"),
    (req, res) => {
      removeSupportPeriod(
        database(),
        guildPrincipal(res.locals),
        String(req.params.id),
      );
      res.sendStatus(204);
    },
  );
  router.get("/films", (req, res) => {
    const { limit, offset } = z
      .object({
        limit: z.coerce.number().int().min(1).max(100).default(100),
        offset: z.coerce.number().int().min(0).max(10000).default(0),
      })
      .parse(req.query);
    const items = database()
      .prepare("SELECT * FROM guild_films ORDER BY title,id LIMIT ? OFFSET ?")
      .all(limit, offset)
      .map((row) => ({
        ...row,
        poster_url: publicFileUrl(row.poster_file_id, row.poster_url),
        meta: row.meta ? JSON.parse(String(row.meta)) : null,
      }));
    res.json({ items, limit, offset });
  });
  router.get("/films/:key", (req, res) => {
    const row = database()
      .prepare(
        "SELECT * FROM guild_films WHERE id=? OR slug=? ORDER BY id LIMIT 1",
      )
      .get(String(req.params.key), String(req.params.key));
    if (!row) throw new GuildAuthError("film_not_found", 404);
    res.json({
      ...row,
      poster_url: publicFileUrl(row.poster_file_id, row.poster_url),
      meta: row.meta ? JSON.parse(String(row.meta)) : null,
    });
  });
  router.get("/film-sessions", (req, res) => {
    const query = z
      .object({
        film_id: z.string().max(128).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(100),
        offset: z.coerce.number().int().min(0).max(10000).default(0),
      })
      .parse(req.query);
    res.json({
      items: database()
        .prepare(
          "SELECT * FROM guild_film_sessions WHERE (? IS NULL OR film_id=?) ORDER BY created_at,id LIMIT ? OFFSET ?",
        )
        .all(
          query.film_id ?? null,
          query.film_id ?? null,
          query.limit,
          query.offset,
        ),
      limit: query.limit,
      offset: query.offset,
    });
  });
  router.get("/public/reviews", (req, res) => {
    const query = z
      .object({
        film_id: z.string().max(128).optional(),
        member_id: z.string().max(128).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(100),
        offset: z.coerce.number().int().min(0).max(10000).default(0),
      })
      .parse(req.query);
    const items = database()
      .prepare(
        "SELECT r.id,r.film_id,r.member_id,r.rating,r.comment,r.updated_at,m.display_name FROM guild_film_reviews r JOIN guild_members m ON m.id=r.member_id WHERE m.status='active' AND m.role IN ('guilder','admin') AND (? IS NULL OR r.film_id=?) AND (? IS NULL OR r.member_id=?) ORDER BY r.updated_at DESC,r.id LIMIT ? OFFSET ?",
      )
      .all(
        query.film_id ?? null,
        query.film_id ?? null,
        query.member_id ?? null,
        query.member_id ?? null,
        query.limit,
        query.offset,
      );
    res.json({ items, limit: query.limit, offset: query.offset });
  });
  router.get(
    "/film-reviews",
    guildMemberGuard(database, "session"),
    (req, res) => {
      const principal = guildPrincipal(res.locals),
        query = z
          .object({
            film_id: z.string().max(128).optional(),
            member_id: z.string().max(128).optional(),
            limit: z.coerce.number().int().min(1).max(100).default(100),
            offset: z.coerce.number().int().min(0).max(10000).default(0),
          })
          .parse(req.query);
      if (principal.role !== "admin" && !query.member_id)
        query.member_id = principal.id;
      if (query.member_id !== principal.id && principal.role !== "admin")
        throw new GuildAuthError("private_history", 403);
      res.json({
        items: database()
          .prepare(
            "SELECT * FROM guild_film_reviews WHERE (? IS NULL OR member_id=?) AND (? IS NULL OR film_id=?) ORDER BY updated_at DESC,id LIMIT ? OFFSET ?",
          )
          .all(
            query.member_id ?? null,
            query.member_id ?? null,
            query.film_id ?? null,
            query.film_id ?? null,
            query.limit,
            query.offset,
          ),
        limit: query.limit,
        offset: query.offset,
      });
    },
  );
  router.post(
    "/film-reviews",
    guildMemberGuard(database, "guilder"),
    (req, res) =>
      res
        .status(201)
        .json(saveFilmReview(database(), guildPrincipal(res.locals), req.body)),
  );
  router.patch(
    "/film-reviews/:id",
    guildMemberGuard(database, "guilder"),
    (req, res) =>
      res.json(
        saveFilmReview(
          database(),
          guildPrincipal(res.locals),
          req.body,
          String(req.params.id),
        ),
      ),
  );
  router.delete(
    "/film-reviews/:id",
    guildMemberGuard(database, "admin"),
    (req, res) => {
      removeFilmReview(
        database(),
        guildPrincipal(res.locals),
        String(req.params.id),
      );
      res.sendStatus(204);
    },
  );
  router.get(
    "/me/xp-ledger",
    guildMemberGuard(database, "session"),
    (req, res) => {
      const { limit, offset } = z
        .object({
          limit: z.coerce.number().int().min(1).max(100).default(100),
          offset: z.coerce.number().int().min(0).max(10000).default(0),
        })
        .parse(req.query);
      res.json({
        items: database()
          .prepare(
            "SELECT * FROM guild_xp_ledger WHERE member_id=? ORDER BY created_at DESC,id LIMIT ? OFFSET ?",
          )
          .all(guildPrincipal(res.locals).id, limit, offset),
        limit,
        offset,
      });
    },
  );
  router.get("/members", guildMemberGuard(database), (req, res) => {
    const { limit, offset, search } = z
      .object({
        limit: z.coerce.number().int().min(1).max(100).default(100),
        offset: z.coerce.number().int().min(0).max(10000).default(0),
        search: z.string().max(100).default(""),
      })
      .parse(req.query);
    res.json(listMemberSheets(database(), limit, offset, search));
  });
  router.get("/members/:key", guildMemberGuard(database), (req, res) =>
    res.json(memberSheet(database(), String(req.params.key))),
  );
  router.get("/top5", (req, res) => {
    const { limit, offset } = z
      .object({
        limit: z.coerce.number().int().min(1).max(100).default(100),
        offset: z.coerce.number().int().min(0).max(10000).default(0),
      })
      .parse(req.query);
    const db = database();
    const where = "FROM guild_top5_entries e";
    const items = db
      .prepare(
        "SELECT e.* " +
          where +
          " ORDER BY e.created_at DESC,e.id LIMIT ? OFFSET ?",
      )
      .all(limit, offset)
      .map(top5Dto);
    res.json({
      items,
      limit,
      offset,
      totalItems: Number(db.prepare("SELECT count(*) n " + where).get()!.n),
    });
  });
  router.get("/top5/:key", (req, res) =>
    res.json(getGuildTop5(database(), String(req.params.key))),
  );
  router.post("/top5", guildMemberGuard(database), (req, res) =>
    res
      .status(201)
      .json(saveGuildTop5(database(), guildPrincipal(res.locals), req.body)),
  );
  router.patch("/top5/:key", guildMemberGuard(database, "admin"), (req, res) =>
    res.json(
      saveGuildTop5(
        database(),
        guildPrincipal(res.locals),
        req.body,
        String(req.params.key),
      ),
    ),
  );
  router.delete(
    "/top5/:key",
    guildMemberGuard(database, "admin"),
    (req, res) => {
      removeGuildTop5(
        database(),
        guildPrincipal(res.locals),
        String(req.params.key),
      );
      res.sendStatus(204);
    },
  );
  router.use(
    (
      error: unknown,
      _req: import("express").Request,
      res: import("express").Response,
      next: import("express").NextFunction,
    ) => {
      if (error instanceof multer.MulterError) {
        res
          .status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400)
          .json({ code: "invalid_upload" });
        return;
      }
      if (error instanceof GuildAuthError) {
        res.status(error.status).json({ code: error.code });
        return;
      }
      next(error);
    },
  );
  return router;
}
export const guildCommunityRouter = createGuildCommunityRouter();
