import type { DatabaseSync } from "node:sqlite";

/** Existing public member IDs identify the two accounts requested by the administrator. */
export function assignDecemberCharacters(db: DatabaseSync) {
  for (const [memberId, character] of [
    ["a8r5k9kep27eru9", "papaco"],
    ["5563a32f1fd5c97", "odac"],
  ]) {
    const member = db
      .prepare("SELECT * FROM guild_members WHERE id=?")
      .get(memberId);
    if (!member) continue;
    if (
      db
        .prepare(
          "SELECT 1 FROM guild_members WHERE tavern_character=? AND id<>?",
        )
        .get(character!, memberId!)
    ) {
      throw Error(
        "Character " + character + " is already assigned to another member",
      );
    }
    const portrait = "/guild/portraits/" + character + ".png";
    const managed =
      !member.avatar_file_id &&
      (!member.avatar_url ||
        member.avatar_url === member.portrait_default ||
        /^\/guild\/portraits\/[a-z0-9-]+\.png$/.test(
          String(member.avatar_url),
        ));
    db.prepare(
      "UPDATE guild_members SET tavern_character=?,portrait_default=?,avatar_url=?,character_name=CASE WHEN character_name IS NULL OR trim(character_name)='' THEN ? ELSE character_name END WHERE id=?",
    ).run(
      character!,
      portrait,
      managed ? portrait : (member.avatar_url ?? null),
      character === "papaco" ? "Papaco" : "Odac",
      memberId!,
    );
  }
}
