import { guildQuestArtReady } from "../database/migrations/guild-quest-art";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { GuildAuthError, type GuildPrincipal } from "./auth";
import { guildId, mutateGuild } from "./transactions";
import { guildUploadsReady } from "../database/migrations/guild-uploads";
export const uploadPurposes = [
  "avatar",
  "top5",
  "achievement",
  "film",
  "fruit",
  "blood",
  "manual",
  "quest",
] as const;
export type GuildUploadPurpose = (typeof uploadPurposes)[number];
export function imageMime(bytes: Buffer) {
  if (
    bytes.length >= 33 &&
    bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) &&
    bytes.subarray(12, 16).toString() === "IHDR" &&
    bytes.readUInt32BE(16) > 0 &&
    bytes.readUInt32BE(20) > 0 &&
    bytes.subarray(-12).equals(Buffer.from("0000000049454e44ae426082", "hex"))
  )
    return "image/png";
  if (
    bytes.length >= 12 &&
    bytes[0] === 255 &&
    bytes[1] === 216 &&
    bytes[2] === 255 &&
    bytes[bytes.length - 2] === 255 &&
    bytes[bytes.length - 1] === 217
  )
    return "image/jpeg";
  if (
    bytes.length >= 20 &&
    bytes.subarray(0, 4).toString() === "RIFF" &&
    bytes.subarray(8, 12).toString() === "WEBP" &&
    bytes.readUInt32LE(4) + 8 === bytes.length &&
    ["VP8 ", "VP8L", "VP8X"].includes(bytes.subarray(12, 16).toString())
  )
    return "image/webp";
  throw new GuildAuthError("invalid_image", 400);
}
export function requireGuildUpload(
  db: DatabaseSync,
  fileId: string,
  memberId: string,
  purpose: GuildUploadPurpose,
) {
  if (purpose === "quest" && !guildQuestArtReady(db))
    throw new GuildAuthError("guild_quest_art_not_provisioned", 503);
  if (!guildUploadsReady(db))
    throw new GuildAuthError("guild_uploads_not_provisioned", 503);
  const row = db
    .prepare(
      "SELECT 1 FROM guild_uploads u JOIN guild_files f ON f.id=u.file_id WHERE u.file_id=? AND f.uploaded_by=? AND u.purpose=? AND f.status='ready' AND f.visibility=?",
    )
    .get(
      fileId,
      memberId,
      purpose,
      ["fruit", "blood", "manual"].includes(purpose) ? "private" : "public",
    );
  if (!row) throw new GuildAuthError("unowned_upload", 403);
}
export function storeGuildUpload(
  db: DatabaseSync,
  root: string,
  principal: GuildPrincipal,
  purpose: GuildUploadPurpose,
  bytes: Buffer,
  originalName: string,
  declaredMime: string,
) {
  if (purpose === "quest" && !guildQuestArtReady(db))
    throw new GuildAuthError("guild_quest_art_not_provisioned", 503);
  if (!guildUploadsReady(db))
    throw new GuildAuthError("guild_uploads_not_provisioned", 503);
  const maximum = ["fruit", "blood", "manual"].includes(purpose)
    ? 8 * 1024 * 1024
    : 2 * 1024 * 1024;
  if (bytes.length > maximum || !bytes.length)
    throw new GuildAuthError("invalid_image_size", 400);
  const mime = imageMime(bytes);
  if (mime !== declaredMime)
    throw new GuildAuthError("image_type_mismatch", 400);
  if (principal.role === "pending" && purpose !== "avatar")
    throw new GuildAuthError("membership_pending", 403);
  if (
    ["achievement", "film", "quest"].includes(purpose) &&
    principal.role !== "admin"
  )
    throw new GuildAuthError("guild_admin_required", 403);
  const resolved = path.resolve(root);
  fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
  if (
    fs.lstatSync(resolved).isSymbolicLink() ||
    fs.realpathSync(resolved) !== resolved
  )
    throw new GuildAuthError("storage_unavailable", 503);
  const id = guildId(),
    key =
      id +
      "." +
      (mime === "image/jpeg" ? "jpg" : mime === "image/png" ? "png" : "webp"),
    filename = path.join(resolved, key);
  fs.writeFileSync(filename, bytes, { flag: "wx", mode: 0o600 });
  try {
    return mutateGuild(db, () => {
      const current = db
        .prepare("SELECT role,status FROM guild_members WHERE id=?")
        .get(principal.id);
      if (
        !current ||
        current.status !== "active" ||
        current.role !== principal.role
      )
        throw new GuildAuthError("member_unavailable", 403);
      const visibility = ["fruit", "blood", "manual"].includes(purpose)
        ? "private"
        : "public";
      db.prepare(
        "INSERT INTO guild_files(id,storage_key,original_name,mime_type,byte_count,sha256,visibility,status,uploaded_by) VALUES(?,?,?,?,?,?,?,'ready',?)",
      ).run(
        id,
        key,
        path.basename(originalName).slice(0, 255),
        mime,
        bytes.length,
        createHash("sha256").update(bytes).digest("hex"),
        visibility,
        principal.id,
      );
      db.prepare("INSERT INTO guild_uploads(file_id,purpose) VALUES(?,?)").run(
        id,
        purpose,
      );
      return {
        id,
        url:
          "/v1/guild/" +
          (visibility === "public" ? "public/" : "") +
          "files/" +
          id,
        visibility,
      };
    });
  } catch (error) {
    fs.rmSync(filename, { force: true });
    throw error;
  }
}
