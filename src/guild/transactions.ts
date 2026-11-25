import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
export const guildId = () => randomBytes(12).toString("hex").slice(0, 15);
export function mutateGuild<T>(db: DatabaseSync, operation: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
