import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { GuildAuthError, type GuildPrincipal } from "./auth";

export function guildFileForMember(
  db: DatabaseSync,
  root: string,
  fileId: string,
  principal: GuildPrincipal,
) {
  const file = db
    .prepare(
      "SELECT id,storage_key,mime_type,visibility,status FROM guild_files WHERE id=? AND status='ready'",
    )
    .get(fileId);
  if (!file) throw new GuildAuthError("file_unavailable", 404);
  if (file.visibility === "private" && principal.role !== "admin") {
    if (principal.role === "pending")
      throw new GuildAuthError("file_unavailable", 404);
    const health = db
      .prepare(
        "SELECT 1 FROM guild_health_submissions WHERE photo_file_id=? AND (member_id=? OR shared=1)",
      )
      .get(fileId, principal.id);
    const manual = db
      .prepare(
        "SELECT 1 FROM guild_manual_submissions WHERE photo_file_id=? AND member_id=?",
      )
      .get(fileId, principal.id);
    if (!health && !manual) throw new GuildAuthError("file_unavailable", 404);
  }
  const key = String(file.storage_key),
    resolvedRoot = path.resolve(root),
    filename = path.join(resolvedRoot, key);
  if (
    path.basename(key) !== key ||
    !fs.existsSync(filename) ||
    fs.lstatSync(filename).isSymbolicLink() ||
    !fs
      .realpathSync(filename)
      .startsWith(fs.realpathSync(resolvedRoot) + path.sep)
  )
    throw new GuildAuthError("file_unavailable", 404);
  const mimeType = String(file.mime_type);
  if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType))
    throw new GuildAuthError("file_unavailable", 404);
  return { filename, mimeType };
}
