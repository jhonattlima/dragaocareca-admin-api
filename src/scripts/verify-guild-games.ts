import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ZodError } from "zod";
import { migrateGuildFoundation } from "../database/migrations/guild-foundation";
import { migrateGuildAuth } from "../database/migrations/guild-auth";
import { getGuildGame, moveGuildGame } from "../guild/game-play";
import type { GuildPrincipal } from "../guild/auth";
const principal: GuildPrincipal = {
  id: "gamer",
  role: "guilder",
  status: "active",
  sessionId: "fixture-session",
};
const now = new Date("2026-11-25T12:00:00Z");
function fixture() {
  const db = new DatabaseSync(":memory:");
  migrateGuildFoundation(db);
  migrateGuildAuth(db);
  db.prepare(
    "INSERT INTO guild_members(id,display_name,slug,role,status,attribute,abilities) VALUES(?,'Fixture','fixture','guilder','active',3,'[]')",
  ).run(principal.id);
  return db;
}
function answer(db: DatabaseSync) {
  return JSON.parse(
    String(
      db
        .prepare(
          "SELECT state FROM guild_game_plays WHERE game='palavra' AND member_id=? ORDER BY day DESC LIMIT 1",
        )
        .get(principal.id)!.state,
    ),
  ).puzzle.word as string;
}
function payload(day: string, expectedVersion: number, move: unknown) {
  return { day, expectedVersion, requestId: randomUUID(), move };
}
function main() {
  let db = fixture();
  try {
    const start = getGuildGame(db, principal, "palavra", [], now);
    assert.equal(start.version, 0);
    assert.equal((start.view as { word: string }).word, "");
    assert.equal("puzzle" in start, false);
    assert.equal("state" in start, false);
    assert.deepEqual(getGuildGame(db, principal, "palavra", [], now), start);
    const word = answer(db),
      wrong = "Z".repeat(word.length),
      command = payload(start.day, 0, { guess: wrong });
    const first = moveGuildGame(db, principal, "palavra", command, [], now);
    assert.equal(first.version, 1);
    assert.equal(first.finished, false);
    assert.deepEqual(
      moveGuildGame(db, principal, "palavra", command, [], now),
      first,
    );
    assert.throws(
      () =>
        moveGuildGame(
          db,
          principal,
          "palavra",
          { ...command, move: { guess: word } },
          [],
          now,
        ),
      /game_request_conflict/,
    );
    assert.throws(
      () =>
        moveGuildGame(
          db,
          principal,
          "palavra",
          payload(start.day, 0, { guess: word }),
          [],
          now,
        ),
      /stale_game_version/,
    );
    const win = payload(start.day, 1, { guess: word }),
      finished = moveGuildGame(db, principal, "palavra", win, [], now);
    assert.equal(finished.finished, true);
    assert.ok(finished.xp > 0);
    assert.equal((finished.view as { word: string }).word, word);
    assert.deepEqual(
      moveGuildGame(db, principal, "palavra", win, [], now),
      finished,
    );
    assert.equal(
      db.prepare("SELECT count(*) n FROM guild_xp_ledger").get()!.n,
      1,
    );
    assert.equal(
      db.prepare("SELECT xp FROM guild_members WHERE id=?").get(principal.id)!
        .xp,
      finished.xp,
    );
    assert.throws(
      () =>
        moveGuildGame(
          db,
          principal,
          "palavra",
          payload(start.day, 2, { guess: word }),
          [],
          now,
        ),
      /game_already_finished/,
    );
    assert.throws(
      () =>
        getGuildGame(db, { ...principal, role: "pending" }, "palavra", [], now),
      /membership_pending/,
    );
    assert.throws(
      () => getGuildGame(db, principal, "trivia", [], now),
      /game_unavailable/,
    );
    assert.throws(
      () =>
        moveGuildGame(
          db,
          principal,
          "desafio",
          payload(start.day, 0, { approach: "fisico", die: 6 }),
          [],
          now,
        ),
      ZodError,
    );
  } finally {
    db.close();
  }
  db = fixture();
  try {
    const start = getGuildGame(db, principal, "palavra", [], now),
      command = payload(start.day, 0, { guess: answer(db) });
    db.exec(
      "CREATE TRIGGER fail_game_reward BEFORE UPDATE OF xp ON guild_members BEGIN SELECT RAISE(ABORT,'fixture_reward_failure'); END",
    );
    assert.throws(
      () => moveGuildGame(db, principal, "palavra", command, [], now),
      /fixture_reward_failure/,
    );
    assert.equal(
      db.prepare("SELECT count(*) n FROM guild_xp_ledger").get()!.n,
      0,
    );
    assert.equal(getGuildGame(db, principal, "palavra", [], now).version, 0);
    db.exec("DROP TRIGGER fail_game_reward");
    const success = moveGuildGame(db, principal, "palavra", command, [], now);
    assert.equal(success.finished, true);
  } finally {
    db.close();
  }
  db = fixture();
  try {
    const start = getGuildGame(db, principal, "palavra", [], now),
      word = answer(db);
    db.prepare(
      "INSERT INTO guild_xp_ledger(id,member_id,event_key,delta_xp,source_domain,source_type) VALUES('imported',?,?,15,'legacy','legacy:palavra')",
    ).run(principal.id, "palavra@" + start.day);
    db.prepare("UPDATE guild_members SET xp=15 WHERE id=?").run(principal.id);
    moveGuildGame(
      db,
      principal,
      "palavra",
      payload(start.day, 0, { guess: word }),
      [],
      now,
    );
    assert.equal(
      db.prepare("SELECT xp FROM guild_members WHERE id=?").get(principal.id)!
        .xp,
      15,
    );
    assert.equal(
      db.prepare("SELECT count(*) n FROM guild_xp_ledger").get()!.n,
      1,
    );
  } finally {
    db.close();
  }
  db = fixture();
  try {
    const before = new Date("2026-11-25T02:59:00Z"),
      after = new Date("2026-11-25T03:00:00Z"),
      start = getGuildGame(db, principal, "palavra", [], before);
    assert.equal(start.day, "2026-11-24");
    assert.throws(
      () =>
        moveGuildGame(
          db,
          principal,
          "palavra",
          payload(start.day, 0, { guess: answer(db) }),
          [],
          after,
        ),
      /new_game_day/,
    );
    assert.equal(
      db.prepare("SELECT count(*) n FROM guild_game_plays").get()!.n,
      1,
    );
  } finally {
    db.close();
  }
  db = fixture();
  try {
    const start = getGuildGame(db, principal, "desafio", [], now);
    assert.equal((start.view as { roll: unknown }).roll, null);
    const command = payload(start.day, 0, {
        approach: "mental",
        ability: null,
      }),
      roll = moveGuildGame(db, principal, "desafio", command, [], now);
    assert.equal(roll.finished, true);
    assert.ok(roll.xp >= 3 && roll.xp <= 12);
    assert.deepEqual(
      moveGuildGame(db, principal, "desafio", command, [], now),
      roll,
    );
    assert.equal(
      db.prepare("SELECT count(*) n FROM guild_xp_ledger").get()!.n,
      1,
    );
  } finally {
    db.close();
  }
  console.log(
    "Guild games verified: hidden views, immutable daily snapshots, retries, stale tabs, request binding, once-only imported rewards, atomic rollback, day rollover and server-owned dice.",
  );
}
main();
