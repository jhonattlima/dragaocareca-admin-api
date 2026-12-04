import { reconcileGuildJourney, creditGuildXp } from "./progression";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { GuildAuthError, ownGuildProfile, type GuildPrincipal } from "./auth";
import { profilePatch } from "./community";
import { guildId, mutateGuild } from "./transactions";
import { birthdayClock } from "./birthdays";

export type GuildGameEpisode = {
  id: number;
  title: string;
  summary: string;
  date: string;
  guests: string[];
  audio: string;
};
type State = Record<string, any>;
type Context = {
  profile: { attribute: number; abilities: unknown[] };
  episodes: GuildGameEpisode[];
};
type Result = { finished: boolean; score: number; total: number; xp: number };
type Engine = {
  key: string;
  xp: number;
  puzzle(day: string, context: Context): State;
  start(puzzle: State, context: Context): State;
  move(state: State, move: unknown, context: Context): unknown;
  result(state: State): Result;
  view(state: State, context: Context): unknown;
};
const engines: Record<string, Engine> = {
  palavra: require("./engines/palavra.cjs"),
  desafio: require("./engines/desafio.cjs"),
  trivia: require("./engines/trivia.cjs"),
  "quem-disse": require("./engines/quem-disse.cjs"),
};
export const playableGuildGames = ["palavra", "desafio"] as const;
export const guildGameCommand = z
  .object({
    day: z.iso.date(),
    expectedVersion: z.number().int().min(0).max(10000),
    requestId: z.uuid(),
    move: z.unknown(),
  })
  .strict();
const moveSchemas = {
  palavra: z.object({ guess: z.string().min(1).max(40) }).strict(),
  desafio: z
    .object({
      approach: z.enum(["fisico", "mental"]),
      ability: z.enum(["especie", "classe", "especial"]).nullable().optional(),
    })
    .strict(),
  trivia: z.object({ answer: z.number().int().min(0).max(10) }).strict(),
  "quem-disse": z.object({ answer: z.number().int().min(0).max(10) }).strict(),
};
const resultSchema = z
  .object({
    finished: z.boolean(),
    score: z.number().finite().min(0).max(100),
    total: z.number().finite().min(1).max(100),
    xp: z.number().int().min(0).max(100),
  })
  .strict()
  .refine(
    (value) => value.score <= value.total && (value.finished || value.xp === 0),
  );
type Receipt = { id: string; digest: string; response: GameResponse };
type Metadata = { receipts: Receipt[] };
export type GameResponse = {
  game: string;
  day: string;
  version: number;
  view: unknown;
  finished: boolean;
  score: number;
  total: number;
  xp: number;
  last: unknown;
};
export class GuildGameRuleError extends Error {}
function gameFor(key: string) {
  const engine = Object.hasOwn(engines, key) ? engines[key] : undefined;
  if (!engine) throw new GuildAuthError("game_not_found", 404);
  if (!(playableGuildGames as readonly string[]).includes(key))
    throw new GuildAuthError("game_unavailable", 403);
  return engine;
}
function ownContext(
  db: DatabaseSync,
  principal: GuildPrincipal,
  episodes: GuildGameEpisode[],
): Context {
  const profile: Record<string, unknown> = ownGuildProfile(db, principal.id),
    parsed = profilePatch.shape.abilities.safeParse(profile.abilities);
  return {
    profile: {
      attribute: Math.trunc(Number(profile.attribute)) || 3,
      abilities: parsed.success ? (parsed.data ?? []) : [],
    },
    episodes,
  };
}
function json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
function response(
  engine: Engine,
  state: State,
  ctx: Context,
  day: string,
  version: number,
  last: unknown = null,
): GameResponse {
  const result = resultSchema.parse(engine.result(state));
  if (result.xp > engine.xp)
    throw new Error("Engine reward exceeds daily maximum");
  return json({
    game: engine.key,
    day,
    version,
    view: engine.view(state, ctx),
    ...result,
    last,
  });
}
function load(
  db: DatabaseSync,
  principal: GuildPrincipal,
  engine: Engine,
  ctx: Context,
  day: string,
) {
  const existing = db
    .prepare(
      "SELECT * FROM guild_game_plays WHERE member_id=? AND game=? AND day=?",
    )
    .get(principal.id, engine.key, day);
  let state: State = existing
    ? JSON.parse(String(existing.state))
    : engine.start(engine.puzzle(day, ctx), ctx);
  if (!state || typeof state !== "object" || Array.isArray(state))
    throw new Error("Invalid persisted game state");
  const metadata = state._guild as Metadata | undefined;
  if (
    metadata &&
    (!Array.isArray(metadata.receipts) || metadata.receipts.length > 32)
  )
    throw new Error("Invalid game protocol state");
  if (existing && Number(existing.state_version) !== 1)
    throw new GuildAuthError("unsupported_game_state", 503);
  if (!metadata) state._guild = { receipts: [] };
  const id = existing ? String(existing.id) : guildId();
  if (!existing) {
    const result = response(engine, state, ctx, day, 0);
    db.prepare(
      "INSERT INTO guild_game_plays(id,member_id,game,day,state,finished,xp) VALUES(?,?,?,?,?,?,?)",
    ).run(
      id,
      principal.id,
      engine.key,
      day,
      JSON.stringify(state),
      Number(result.finished),
      result.xp,
    );
  }
  return {
    id,
    state,
    metadata: state._guild as Metadata,
    version: Number(existing?.version ?? 0),
  };
}
function allowed(principal: GuildPrincipal) {
  if (principal.status !== "active" || principal.role === "pending")
    throw new GuildAuthError("membership_pending", 403);
}
export function getGuildGame(
  db: DatabaseSync,
  principal: GuildPrincipal,
  key: string,
  episodes: GuildGameEpisode[] = [],
  now = new Date(),
) {
  allowed(principal);
  const engine = gameFor(key),
    day = birthdayClock(now).day;
  return mutateGuild(db, () => {
    const ctx = ownContext(db, principal, episodes),
      play = load(db, principal, engine, ctx, day);
    return response(engine, play.state, ctx, day, play.version);
  });
}
export function moveGuildGame(
  db: DatabaseSync,
  principal: GuildPrincipal,
  key: string,
  input: unknown,
  episodes: GuildGameEpisode[] = [],
  now = new Date(),
) {
  allowed(principal);
  const engine = gameFor(key),
    command = guildGameCommand.parse(input),
    day = birthdayClock(now).day;
  if (command.day !== day) throw new GuildAuthError("new_game_day", 409);
  const move = moveSchemas[key as keyof typeof moveSchemas].parse(command.move),
    digest = createHash("sha256").update(JSON.stringify(move)).digest("hex");
  return mutateGuild(db, () => {
    const ctx = ownContext(db, principal, episodes),
      play = load(db, principal, engine, ctx, day),
      receipt = play.metadata.receipts.find(
        (item) => item.id === command.requestId,
      );
    if (receipt) {
      if (receipt.digest !== digest)
        throw new GuildAuthError("game_request_conflict", 409);
      return receipt.response;
    }
    if (play.version !== command.expectedVersion)
      throw new GuildAuthError("stale_game_version", 409);
    if (engine.result(play.state).finished)
      throw new GuildAuthError("game_already_finished", 409);
    let last: unknown;
    try {
      last = engine.move(play.state, move, ctx);
    } catch (error) {
      if (error instanceof Error && (error as Error & { game?: boolean }).game)
        throw new GuildGameRuleError(error.message);
      throw error;
    }
    const next = play.version + 1,
      result = response(engine, play.state, ctx, day, next, last);
    play.metadata.receipts.push({
      id: command.requestId,
      digest,
      response: result,
    });
    play.metadata.receipts = play.metadata.receipts.slice(-32);
    if (result.finished) {
      creditGuildXp(db, {
        memberId: principal.id,
        eventKey: key + "@" + day,
        xp: result.xp,
        score: result.score,
        total: result.total,
        domain: "game",
        type: "daily-game",
        sourceId: play.id,
      });
      reconcileGuildJourney(db, principal.id);
    }
    const saved = db
      .prepare(
        "UPDATE guild_game_plays SET state=?,finished=?,xp=?,updated_at=?,version=? WHERE id=? AND version=?",
      )
      .run(
        JSON.stringify(play.state),
        Number(result.finished),
        result.xp,
        new Date().toISOString(),
        next,
        play.id,
        play.version,
      );
    if (!saved.changes) throw new GuildAuthError("stale_game_version", 409);
    return result;
  });
}
