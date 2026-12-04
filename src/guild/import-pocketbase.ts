import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import {
  getGuildSchemaState,
  guildTables,
  migrateGuildFoundation,
} from "../database/migrations/guild-foundation";
import { migrateGuildAuth } from "../database/migrations/guild-auth";
import { migrateGuildUploads } from "../database/migrations/guild-uploads";
import { migrateGuildQuestArt } from "../database/migrations/guild-quest-art";
import { migrateGuildAccountLinks } from "../database/migrations/guild-account-links";
import { migrateGuildTavern } from "../database/migrations/guild-tavern";
import { migrateGuildConsolidation } from "../database/migrations/guild-consolidation";
import { migrateGuildLegacyTop5 } from "../database/migrations/guild-legacy-top5";

type Row = Record<string, SQLInputValue>;
type PlanRow = {
  table: string;
  row: Row;
  sourceCollection: string;
  sourceId: string;
  fingerprint: string;
};
type FilePlan = { source: string; key: string; sha256: string };
const destinations: Record<string, string> = {
  dc_profiles: "members",
  dc_support_periods: "support_periods",
  dc_support_reconciliation: "support_reconciliations",
  dc_achievements: "achievements",
  dc_profile_achievements: "member_achievements",
  dc_entries: "top5_entries",
  dc_films: "films",
  dc_film_sessions: "film_sessions",
  dc_film_reviews: "film_reviews",
  dc_film_talk: "film_discussions",
  dc_film_watchers: "film_watchers",
  dc_quest_log: "xp_ledger",
  dc_game_plays: "game_plays",
  dc_fruit_photos: "health_submissions",
  dc_blood_photos: "health_submissions",
  dc_manual_quests: "manual_quests",
  dc_manual_submissions: "manual_submissions",
  dc_scroll_bank: "scrolls",
  dc_events: "events",
  dc_event_scrolls: "event_scrolls",
  dc_scroll_finds: "scroll_discoveries",
  dc_birthday_wishes: "birthday_wishes",
  dc_reminder_preferences: "reminder_preferences",
  dc_notifications: "notifications",
  dc_push_subscriptions: "push_subscriptions",
  dc_push_deliveries: "push_deliveries",
  dc_tavern_notice_state: "tavern_notice_state",
  dc_admin_audit_log: "audit_log",
  dc_management_audit: "audit_log",
};
export const sourceGuildCollections = Object.keys(destinations);
const identifier = (value: string) => '"' + value.replace(/"/g, '""') + '"';
const digest = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");
const stable = (row: Row) =>
  JSON.stringify(
    Object.keys(row)
      .sort()
      .map((key) => [key, row[key]]),
  );
const idFor = (value: string) => digest(value).slice(0, 15);
const rename: Record<string, string> = {
  profile_id: "member_id",
  owner: "member_id",
  created: "created_at",
  updated: "updated_at",
};
const sourceDomain = (key: string): string =>
  /^(palavra|desafio|trivia|quem-disse)@/.test(key)
    ? "game"
    : /^(fruta|sangue)@|^manual:/.test(key)
      ? "mission"
      : /^filmao@/.test(key)
        ? "community"
        : /^scroll:/.test(key)
          ? "event"
          : "legacy";
const mimetype = (filename: string) =>
  ({
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
  })[path.extname(filename).toLowerCase()] ?? "application/octet-stream";

export type GuildImportOptions = {
  sourceDatabase: string;
  sourceStorage: string;
  targetDatabase: string;
  targetStorage: string;
  expectedSourceSha256?: string;
  baselineDatabase?: string;
  expectedBaselineSha256?: string;
  apply?: boolean;
};

// This matches the destination table's durable natural key. Live text, path,
// read state and timestamps may differ from the backup and must be preserved.
const notificationIdentity = ["member_id", "slot"];
const sameNotification = (left: Row, right: Row) =>
  notificationIdentity.every((key) => left[key] === right[key]);
const isoTimestamp = (value: SQLInputValue) => {
  const time = Date.parse(String(value ?? ""));
  if (!Number.isFinite(time)) throw new Error("Invalid baseline timestamp");
  return new Date(time).toISOString();
};

/** No env/provider imports. All paths explicit; legacy credentials and outbound jobs are never activated. */
export function importPocketBaseGuild(options: GuildImportOptions) {
  for (const value of [
    options.sourceDatabase,
    options.sourceStorage,
    options.targetDatabase,
    options.targetStorage,
    ...(options.baselineDatabase ? [options.baselineDatabase] : []),
  ]) {
    if (!path.isAbsolute(value))
      throw new Error("All import paths must be absolute");
  }
  if (
    fs.realpathSync(options.sourceDatabase) ===
    fs.realpathSync(options.targetDatabase)
  )
    throw new Error("Source and target must be different databases");
  if (Boolean(options.baselineDatabase) !== Boolean(options.expectedBaselineSha256))
    throw new Error("Baseline database and approved hash must be provided together");
  if (
    options.baselineDatabase &&
    [options.sourceDatabase, options.targetDatabase].some(
      (value) => fs.realpathSync(value) === fs.realpathSync(options.baselineDatabase!),
    )
  )
    throw new Error("Baseline database must be distinct from source and target");
  const sourceStorage = fs.realpathSync(options.sourceStorage);
  const targetStorage = path.resolve(options.targetStorage);
  if (
    targetStorage === sourceStorage ||
    targetStorage.startsWith(sourceStorage + path.sep) ||
    sourceStorage.startsWith(targetStorage + path.sep)
  )
    throw new Error("Target storage cannot overlap source storage");
  for (let directory = targetStorage; ; directory = path.dirname(directory)) {
    if (fs.existsSync(directory) && fs.lstatSync(directory).isSymbolicLink())
      throw new Error("Target storage path cannot contain symlinks");
    if (path.dirname(directory) === directory) break;
  }
  if (
    fs.existsSync(options.sourceDatabase + "-wal") &&
    fs.statSync(options.sourceDatabase + "-wal").size
  )
    throw new Error(
      "Provide a consistent offline backup without outstanding WAL",
    );
  if (
    options.baselineDatabase &&
    fs.existsSync(options.baselineDatabase + "-wal") &&
    fs.statSync(options.baselineDatabase + "-wal").size
  )
    throw new Error(
      "Provide a consistent baseline backup without outstanding WAL",
    );
  const sourceBytes = fs.readFileSync(options.sourceDatabase);
  const sourceSha256 = digest(sourceBytes);
  if (
    options.expectedSourceSha256 &&
    sourceSha256 !== options.expectedSourceSha256
  )
    throw new Error("Source snapshot hash does not match the approved backup");
  const baselineBytes = options.baselineDatabase
    ? fs.readFileSync(options.baselineDatabase)
    : undefined;
  const baselineSha256 = baselineBytes ? digest(baselineBytes) : undefined;
  if (
    baselineSha256 &&
    baselineSha256 !== options.expectedBaselineSha256
  )
    throw new Error("Baseline snapshot hash does not match the approved backup");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "dc-guild-import-"));
  const copy = path.join(temp, "source.sqlite");
  fs.writeFileSync(copy, sourceBytes, { mode: 0o600 });
  const baselineCopy = baselineBytes ? path.join(temp, "baseline.sqlite") : undefined;
  if (baselineCopy) fs.writeFileSync(baselineCopy, baselineBytes!, { mode: 0o600 });
  const source = new DatabaseSync(copy, { readOnly: true });
  const baseline = baselineCopy
    ? new DatabaseSync(baselineCopy, { readOnly: true })
    : undefined;
  const target = new DatabaseSync(options.targetDatabase, {
    readOnly: !options.apply,
  });
  const rehearsal = new DatabaseSync(":memory:");
  const copiedFiles: string[] = [];
  let committed = false;
  try {
    if (source.prepare("PRAGMA quick_check").get()!.quick_check !== "ok")
      throw new Error("Source integrity check failed");
    if (
      baseline &&
      baseline.prepare("PRAGMA quick_check").get()!.quick_check !== "ok"
    )
      throw new Error("Baseline integrity check failed");
    target.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000");
    if (getGuildSchemaState(target) !== "ready")
      throw new Error("Target Guild schema must be provisioned and compatible");
    // Rehearse against the complete current schema.  Foundation-only rehearsal
    // breaks idempotent imports as soon as a later migration adds columns to a
    // table that already contains imported rows (for example push origin).
    migrateGuildFoundation(rehearsal);
    migrateGuildAuth(rehearsal);
    migrateGuildUploads(rehearsal);
    migrateGuildQuestArt(rehearsal);
    migrateGuildAccountLinks(rehearsal);
    migrateGuildTavern(rehearsal);
    migrateGuildConsolidation(rehearsal);
    migrateGuildLegacyTop5(rehearsal);
    rehearsal.exec("PRAGMA foreign_keys=OFF");
    for (const table of guildTables) {
      if (table === "guild_schema_migrations") continue;
      const rows = target
        .prepare(`SELECT * FROM ${identifier(table)}`)
        .all() as Row[];
      for (const row of rows) insert(rehearsal, table, row);
    }
    rehearsal.exec("PRAGMA foreign_keys=ON");
    const collections = source
      .prepare(
        "SELECT id,name,fields FROM _collections WHERE name LIKE 'dc_%' AND type<>'view'",
      )
      .all() as unknown as { id: string; name: string; fields: string }[];
    const present = new Set(collections.map((c) => c.name));
    for (const name of Object.keys(destinations))
      if (!present.has(name))
        throw new Error(`Missing expected source collection: ${name}`);
    const unknown = collections.filter(
      (c) => !destinations[c.name] && c.name !== "dc_login_codes",
    );
    if (unknown.length)
      throw new Error(
        "Unmapped source collections exist; update the importer before proceeding",
      );
    const plans: PlanRow[] = [];
    const files: FilePlan[] = [];
    const ids = new Map<string, string>();
    const used = new Map<string, Set<string>>();
    const rowsByCollection = new Map<string, Row[]>();
    for (const collection of collections
      .filter((c) => destinations[c.name])
      .sort((a, b) => a.name.localeCompare(b.name))) {
      const rows = source
        .prepare(`SELECT * FROM ${identifier(collection.name)} ORDER BY id`)
        .all() as Row[];
      rowsByCollection.set(collection.name, rows);
      const table = "guild_" + destinations[collection.name];
      const occupied = used.get(table) ?? new Set<string>();
      used.set(table, occupied);
      for (const row of rows) {
        const original = String(row.id);
        if (
          !/^[a-zA-Z0-9_-]{1,128}$/.test(original) ||
          !/^[a-zA-Z0-9_-]{1,128}$/.test(collection.id)
        )
          throw new Error("Unsafe source record identifier");
        let id = original;
        if (occupied.has(id)) id = idFor(collection.name + ":" + original);
        if (occupied.has(id))
          throw new Error("Unresolvable source ID collision");
        occupied.add(id);
        ids.set(collection.name + ":" + original, id);
      }
    }
    for (const collection of collections.filter((c) => destinations[c.name])) {
      const table = "guild_" + destinations[collection.name];
      const fields = JSON.parse(collection.fields) as {
        name: string;
        type: string;
        collectionId?: string;
        protected?: boolean;
        maxSelect?: number;
      }[];
      const schema = rehearsal
        .prepare(`PRAGMA table_info(${identifier(table)})`)
        .all() as unknown as { name: string; notnull: number }[];
      const columns = new Set(schema.map((c) => c.name));
      const fkColumns = new Set(
        (
          rehearsal
            .prepare(`PRAGMA foreign_key_list(${identifier(table)})`)
            .all() as unknown as { from: string }[]
        ).map((f) => f.from),
      );
      for (const record of rowsByCollection.get(collection.name)!) {
        const row: Row = { id: ids.get(collection.name + ":" + record.id)! };
        for (const [key, raw] of Object.entries(record)) {
          const field = fields.find((f) => f.name === key);
          let name = rename[key] ?? key;
          if (collection.name === "dc_quest_log" && key === "quest")
            name = "event_key";
          if (collection.name === "dc_quest_log" && key === "xp")
            name = "delta_xp";
          if (
            collection.name === "dc_admin_audit_log" &&
            key === "admin_user_id"
          )
            name = "actor_id";
          if (field?.type === "file") {
            name = key + "_file_id";
            if (!columns.has(name)) throw new Error("Unmapped file field");
            if (!raw) {
              row[name] = null;
              continue;
            }
            const filename = String(raw);
            if (
              path.basename(filename) !== filename ||
              filename.includes("\\") ||
              filename.includes("\0")
            )
              throw new Error("Unsafe source filename");
            const candidate = path.join(
              sourceStorage,
              collection.id,
              String(record.id),
              filename,
            );
            const real = fs.realpathSync(candidate);
            if (
              !real.startsWith(sourceStorage + path.sep) ||
              fs.lstatSync(candidate).isSymbolicLink() ||
              !fs.statSync(real).isFile()
            )
              throw new Error("Unsafe source media path");
            const bytes = fs.readFileSync(real),
              sha256 = digest(bytes);
            const fileId = idFor(
              collection.name + ":" + record.id + ":" + key + ":" + filename,
            );
            const storageKey = fileId + path.extname(filename).toLowerCase();
            const privateProof = [
              "dc_fruit_photos",
              "dc_blood_photos",
              "dc_manual_submissions",
            ].includes(collection.name);
            const fileRow: Row = {
              id: fileId,
              storage_key: storageKey,
              original_name: filename,
              mime_type: mimetype(filename),
              byte_count: bytes.length,
              sha256,
              visibility:
                field.protected || privateProof ? "private" : "public",
              status: "ready",
              created_at: new Date(String(record.created)).toISOString(),
            };
            plans.push({
              table: "guild_files",
              row: fileRow,
              sourceCollection: collection.name + "#" + key,
              sourceId: String(record.id),
              fingerprint: digest(stable(fileRow)),
            });
            files.push({ source: real, key: storageKey, sha256 });
            row[name] = fileId;
            continue;
          }
          if (!columns.has(name) || key === "id") continue;
          let value = raw;
          if (field?.type === "relation" && raw) {
            const referenced = collections.find(
              (c) => c.id === field.collectionId,
            );
            if (referenced && destinations[referenced.name])
              value = ids.get(referenced.name + ":" + raw) ?? raw;
          }
          if (fkColumns.has(name) && value === "") value = null;
          if (name === "end_date" && value === "") value = null;
          if (field?.type === "json" && value === "") value = null;
          if (
            (name === "created_at" || name === "updated_at") &&
            typeof value === "string" &&
            value
          ) {
            const time = Date.parse(value);
            if (!Number.isFinite(time))
              throw new Error("Invalid source timestamp");
            value = new Date(time).toISOString();
          }
          row[name] = value;
        }
        if (collection.name === "dc_profiles") {
          for (const [kind, key, purpose] of [
            ["phone", "phone", "login-contact"],
            ["email", "email", "login-contact"],
            ["email", "contact_email", "contact"],
          ]) {
            const raw = String(record[key] ?? "").trim();
            if (!raw || raw.toLowerCase().endsWith("@noemail.invalid"))
              continue;
            const value = kind === "email" ? raw.toLowerCase() : raw;
            const contact: Row = {
              id: idFor("contact:" + record.id + ":" + kind + ":" + value),
              member_id: row.id,
              kind,
              normalized_value: value,
              purpose,
            };
            if (
              !plans.some(
                (p) =>
                  p.table === "guild_member_contacts" &&
                  p.row.id === contact.id,
              )
            )
              plans.push({
                table: "guild_member_contacts",
                row: contact,
                sourceCollection: "dc_profiles#contact:" + key,
                sourceId: String(record.id),
                fingerprint: digest(stable(contact)),
              });
          }
        }
        if (
          collection.name === "dc_fruit_photos" ||
          collection.name === "dc_blood_photos"
        ) {
          row.kind = collection.name === "dc_fruit_photos" ? "fruit" : "blood";
          row.next_eligible_day = record.next_day || null;
        }
        if (collection.name === "dc_quest_log") {
          row.source_domain = sourceDomain(String(record.quest));
          row.source_type = "legacy:" + String(record.quest).split(/[@:]/)[0];
        }
        if (collection.name === "dc_admin_audit_log")
          row.domain = "administrative";
        if (collection.name === "dc_management_audit") {
          row.actor_id = record.actor || null;
          row.target_type = "legacy";
          row.target_id = record.target;
          row.domain = "management";
        }
        if (table === "guild_audit_log") {
          row.source_collection = collection.name;
          row.source_id = record.id;
        }
        if (table === "guild_achievements") {
          row.scope = "guild";
          row.game_key = null;
        }
        if (table === "guild_push_deliveries") {
          row.status = record.sent ? "sent" : "cancelled";
          row.lease = null;
        }
        plans.push({
          table,
          row,
          sourceCollection: collection.name,
          sourceId: String(record.id),
          fingerprint: digest(stable(record)),
        });
      }
    }
    function applyPlans(db: DatabaseSync) {
      let inserted = 0,
        unchanged = 0,
        reconciled = 0,
        updated = 0;
      db.exec("BEGIN IMMEDIATE; PRAGMA defer_foreign_keys=ON");
      try {
        for (const plan of plans) {
          const sourceKey =
            "pocketbase:" + plan.sourceCollection + ":" + plan.sourceId;
          const mapping = db
            .prepare(
              "SELECT * FROM guild_import_map WHERE source='pocketbase' AND source_collection=? AND source_id=?",
            )
            .get(plan.sourceCollection, plan.sourceId) as Row | undefined;
          const targetId = String(mapping?.target_id ?? plan.row.id);
          const existing = db
            .prepare(`SELECT * FROM ${identifier(plan.table)} WHERE id=?`)
            .get(targetId) as Row | undefined;
          if (mapping) {
            if (mapping.fingerprint !== plan.fingerprint) {
              if (
                !baseline ||
                !baselineSha256 ||
                plan.sourceCollection !== "dc_profiles" ||
                plan.table !== "guild_members" ||
                mapping.target_id !== plan.row.id ||
                mapping.target_table !== plan.table ||
                mapping.run_id !== baselineSha256 ||
                !existing
              )
                throw new Error(
                  "Previously imported record changed; refusing to overwrite live changes",
                );
              const previous = baseline
                .prepare("SELECT * FROM dc_profiles WHERE id=?")
                .get(plan.sourceId) as Row | undefined;
              const current = source
                .prepare("SELECT * FROM dc_profiles WHERE id=?")
                .get(plan.sourceId) as Row | undefined;
              if (!previous || !current || digest(stable(previous)) !== mapping.fingerprint)
                throw new Error("Baseline does not match the prior imported profile");
              const changedKeys = new Set(
                [...new Set([...Object.keys(previous), ...Object.keys(current)])].filter(
                  (key) => previous[key] !== current[key],
                ),
              );
              if (
                !changedKeys.size ||
                [...changedKeys].some((key) => !["support_months", "updated"].includes(key)) ||
                Object.entries(plan.row).some(
                  ([key, value]) => key !== "updated_at" && existing[key] !== value,
                ) ||
                existing.updated_at !== isoTimestamp(previous.updated)
              )
                throw new Error(
                  "Profile delta conflicts with live changes; refusing to overwrite",
                );
              db.prepare("UPDATE guild_members SET updated_at=? WHERE id=?").run(
                plan.row.updated_at!,
                plan.row.id!,
              );
              db.prepare(
                "UPDATE guild_import_map SET fingerprint=?,run_id=?,imported_at=? WHERE id=?",
              ).run(
                plan.fingerprint,
                sourceSha256,
                new Date().toISOString(),
                mapping.id!,
              );
              updated++;
              continue;
            }
            const notificationMatch =
              plan.table === "guild_notifications" &&
              mapping.target_table === plan.table &&
              existing &&
              sameNotification(existing, plan.row);
            if (
              (!notificationMatch && mapping.target_id !== plan.row.id) ||
              mapping.target_table !== plan.table ||
              !existing ||
              (!notificationMatch &&
                Object.entries(plan.row).some(([k, v]) => existing[k] !== v))
            )
              throw new Error(
                "Previously imported record changed; refusing to overwrite live changes",
              );
            unchanged++;
            continue;
          }
          if (plan.table === "guild_notifications") {
            const matches = db
              .prepare(
                `SELECT * FROM guild_notifications WHERE member_id IS ? AND slot IS ?`,
              )
              .all(...notificationIdentity.map((key) => plan.row[key])) as Row[];
            if (matches.length > 1)
              throw new Error("Multiple live notifications match one source record");
            if (matches.length === 1) {
              insert(db, "guild_import_map", {
                id: idFor(sourceKey),
                source: "pocketbase",
                source_collection: plan.sourceCollection,
                source_id: plan.sourceId,
                target_table: plan.table,
                target_id: matches[0]!.id,
                fingerprint: plan.fingerprint,
                run_id: sourceSha256,
                imported_at: new Date().toISOString(),
              });
              reconciled++;
              continue;
            }
          }
          if (existing)
            throw new Error(
              "Target contains an unmapped record; reconciliation required",
            );
          insert(db, plan.table, plan.row);
          insert(db, "guild_import_map", {
            id: idFor(sourceKey),
            source: "pocketbase",
            source_collection: plan.sourceCollection,
            source_id: plan.sourceId,
            target_table: plan.table,
            target_id: plan.row.id,
            fingerprint: plan.fingerprint,
            run_id: sourceSha256,
            imported_at: new Date().toISOString(),
          });
          inserted++;
        }
        if (db.prepare("PRAGMA foreign_key_check").all().length)
          throw new Error("Imported relationships failed validation");
        const mismatch = db
          .prepare(
            "SELECT m.id FROM guild_members m LEFT JOIN guild_xp_ledger l ON l.member_id=m.id GROUP BY m.id HAVING m.xp<>COALESCE(SUM(l.delta_xp),0)",
          )
          .all();
        if (mismatch.length)
          throw new Error("Member XP does not reconcile with imported ledger");
        db.exec("COMMIT");
        return { inserted, unchanged, reconciled, updated };
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
    const validation = applyPlans(rehearsal);
    const privateFiles = plans.filter(
      (p) => p.table === "guild_files" && p.row.visibility === "private",
    ).length;
    const report = {
      sourceSha256,
      sourceRows: Array.from(rowsByCollection.values()).reduce(
        (sum, r) => sum + r.length,
        0,
      ),
      expiredLoginChallengesSkipped: Number(
        source.prepare("SELECT COUNT(*) AS n FROM dc_login_codes").get()!.n,
      ),
      plannedRecords: plans.length,
      files: files.length,
      privateFiles,
      sourceSupportMonths: (rowsByCollection.get("dc_profiles") ?? []).reduce(
        (sum, r) => sum + Number(r.support_months),
        0,
      ),
      members: rowsByCollection.get("dc_profiles")!.length,
      xp: Number(
        rehearsal.prepare("SELECT SUM(xp) AS xp FROM guild_members").get()!.xp,
      ),
      ...validation,
      applied: Boolean(options.apply),
    };
    if (!options.apply) return report;
    fs.mkdirSync(targetStorage, { recursive: true, mode: 0o700 });
    for (const file of files) {
      const destination = path.join(targetStorage, file.key);
      if (fs.existsSync(destination)) {
        if (
          fs.lstatSync(destination).isSymbolicLink() ||
          digest(fs.readFileSync(destination)) !== file.sha256
        )
          throw new Error("Target media conflicts with the approved snapshot");
      } else {
        fs.copyFileSync(file.source, destination, fs.constants.COPYFILE_EXCL);
        copiedFiles.push(destination);
        fs.chmodSync(destination, 0o600);
        if (digest(fs.readFileSync(destination)) !== file.sha256)
          throw new Error("Source media changed during import");
      }
    }
    applyPlans(target);
    committed = true;
    return report;
  } finally {
    if (options.apply && !committed)
      for (const file of copiedFiles) fs.rmSync(file, { force: true });
    source.close();
    baseline?.close();
    target.close();
    rehearsal.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
function insert(db: DatabaseSync, table: string, row: Row) {
  const columns = Object.keys(row);
  db.prepare(
    `INSERT INTO ${identifier(table)} (${columns.map(identifier).join(",")}) VALUES(${columns.map(() => "?").join(",")})`,
  ).run(...columns.map((key) => row[key]!));
}
