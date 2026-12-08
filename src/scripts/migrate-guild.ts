import {migrateGuildMemberTools, guildMemberToolsReady, GUILD_MEMBER_TOOLS_VERSION} from "../database/migrations/guild-member-tools";
import {migrateGuildDecemberCharacters, guildDecemberCharactersReady, GUILD_DECEMBER_CHARACTERS_VERSION} from "../database/migrations/guild-december-characters";
import {
  migrateGuildLegacyTop5,
  guildLegacyTop5Ready,
  GUILD_LEGACY_TOP5_VERSION,
} from "../database/migrations/guild-legacy-top5";
import {
  migrateGuildConsolidation,
  guildConsolidationReady,
  GUILD_CONSOLIDATION_VERSION,
} from "../database/migrations/guild-consolidation";
import {
  migrateGuildTavern,
  guildTavernReady,
  GUILD_TAVERN_VERSION,
} from "../database/migrations/guild-tavern";
import {
  migrateGuildAccountLinks,
  guildAccountLinksReady,
  GUILD_ACCOUNT_LINK_VERSION,
} from "../database/migrations/guild-account-links";
import {
  migrateGuildQuestArt,
  guildQuestArtReady,
  GUILD_QUEST_ART_VERSION,
} from "../database/migrations/guild-quest-art";
import {
  migrateGuildUploads,
  guildUploadsReady,
  GUILD_UPLOAD_VERSION,
} from "../database/migrations/guild-uploads";
import {
  migrateGuildAuth,
  guildAuthReady,
  GUILD_AUTH_VERSION,
} from "../database/migrations/guild-auth";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  getGuildSchemaState,
  migrateGuildFoundation,
  GUILD_SCHEMA_VERSION,
  guildSchemaChecksum,
  guildTables,
} from "../database/migrations/guild-foundation";

// No config/env import: an explicit database is mandatory; no accidental production defaults.
const args = process.argv.slice(2);
const valid =
  args.length >= 2 &&
  args[0] === "--database" &&
  args[1] &&
  (args.length === 2 || (args.length === 3 && args[2] === "--apply"));
if (!valid) {
  console.error(
    "Usage: migrate:guild -- --database /absolute/path/existing-copy.sqlite [--apply]",
  );
  process.exitCode = 1;
} else {
  const filename = args[1]!;
  if (
    !path.isAbsolute(filename) ||
    !fs.existsSync(filename) ||
    !fs.statSync(filename).isFile()
  ) {
    throw new Error(
      "Provide an absolute path to an existing database; rehearse against an isolated backup first",
    );
  }
  const apply = args.includes("--apply");
  const db = new DatabaseSync(filename, { readOnly: !apply });
  try {
    console.log(
      JSON.stringify(
        apply
          ? {
              foundation: migrateGuildFoundation(db),
              auth: migrateGuildAuth(db),
              uploads: migrateGuildUploads(db),
              questArt: migrateGuildQuestArt(db),
              accountLinks: migrateGuildAccountLinks(db),
              tavern: migrateGuildTavern(db),
              consolidation: migrateGuildConsolidation(db),
              legacyTop5: migrateGuildLegacyTop5(db),
              memberTools: migrateGuildMemberTools(db),
              decemberCharacters: migrateGuildDecemberCharacters(db),
            }
          : {
              dryRun: true,
              decemberCharacters: {ready:guildDecemberCharactersReady(db),version:GUILD_DECEMBER_CHARACTERS_VERSION},
              memberTools: {ready:guildMemberToolsReady(db),version:GUILD_MEMBER_TOOLS_VERSION},
              legacyTop5: {
                ready: guildLegacyTop5Ready(db),
                version: GUILD_LEGACY_TOP5_VERSION,
              },
              consolidation: {
                ready: guildConsolidationReady(db),
                version: GUILD_CONSOLIDATION_VERSION,
              },
              tavern: {
                ready: guildTavernReady(db),
                version: GUILD_TAVERN_VERSION,
              },
              accountLinks: {
                ready: guildAccountLinksReady(db),
                version: GUILD_ACCOUNT_LINK_VERSION,
              },
              questArt: {
                ready: guildQuestArtReady(db),
                version: GUILD_QUEST_ART_VERSION,
              },
              uploads: {
                ready: guildUploadsReady(db),
                version: GUILD_UPLOAD_VERSION,
              },
              auth: { ready: guildAuthReady(db), version: GUILD_AUTH_VERSION },
              state: getGuildSchemaState(db),
              version: GUILD_SCHEMA_VERSION,
              checksum: guildSchemaChecksum,
              tables: guildTables,
            },
        null,
        2,
      ),
    );
  } finally {
    db.close();
  }
}
