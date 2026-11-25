import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrateGuildFoundation } from "../database/migrations/guild-foundation";
import { migrateGuildUploads } from "../database/migrations/guild-uploads";
import { migrateGuildAuth } from "../database/migrations/guild-auth";
import { issueGuildSession, type GuildAuthSettings } from "../guild/auth";

async function main() {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "dc-guild-auth-http-"),
  );
  const cwd = process.cwd();
  const db = new DatabaseSync(":memory:");
  let server: import("node:http").Server | undefined;
  try {
    process.chdir(directory);
    Object.assign(process.env, {
      NODE_ENV: "development",
      AUTH_BYPASS: "false",
      JWT_SECRET: "synthetic-podcast-secret",
      GOOGLE_CLIENT_ID: "fixture-client",
      DISABLE_BACKGROUND_WORKERS: "true",
      SQLITE_PATH: path.join(directory, "unused.sqlite"),
      GUILD_STORAGE_ROOT: directory,
      FEED_BASE_LINK: "https://fixture.invalid",
      FEED_AUDIO_BASE: "https://fixture.invalid/audio",
      FEED_IMAGE_BASE: "https://fixture.invalid/images",
      FEED_TITLE: "Fixture",
      FEED_DESCRIPTION: "Fixture",
      FEED_SITE: "https://fixture.invalid",
    });
    const [
      { default: express },
      { createGuildRouter },
      { createGuildAuthRouter },
      { signAccessToken },
      { createGuildCommunityRouter },
      { ZodError },
    ] = await Promise.all([
      import("express"),
      import("../routes/guild.routes.js"),
      import("../routes/guild-auth.routes.js"),
      import("../auth/auth.service.js"),
      import("../routes/guild-community.routes.js"),
      import("zod"),
    ]);
    migrateGuildFoundation(db);
    migrateGuildAuth(db);
    assert.equal(migrateGuildUploads(db).applied, true);
    assert.equal(migrateGuildUploads(db).applied, false);
    const settings: GuildAuthSettings = {
      allowedOrigins: ["https://guild.invalid"],
      sessionSeconds: 3600,
      telegram: { clientId: "", clientSecret: "" },
      google: { clientId: "", clientSecret: "" },
    };
    for (const [id, role] of [
      ["owner", "guilder"],
      ["other", "guilder"],
      ["admin", "admin"],
      ["pending", "pending"],
    ])
      db.prepare(
        "INSERT INTO guild_members(id,display_name,slug,role,status) VALUES(?,?,?,?,?)",
      ).run(id!, id!, id!, role!, "active");
    const tokens = Object.fromEntries(
      ["owner", "other", "admin", "pending"].map((id) => [
        id,
        issueGuildSession(db, id, settings).token,
      ]),
    );
    const podcast = signAccessToken({ email: "operator@example.invalid" });
    for (const [id, shared] of [
      ["private", 0],
      ["shared", 1],
    ]) {
      fs.writeFileSync(path.join(directory, id! + ".png"), "synthetic-proof");
      db.prepare(
        "INSERT INTO guild_files(id,storage_key,original_name,mime_type,byte_count,sha256,visibility,status) VALUES(?,?,?,'image/png',15,?,'private','ready')",
      ).run(id!, id! + ".png", id! + ".png", "a".repeat(64));
      db.prepare(
        "INSERT INTO guild_health_submissions(id,member_id,day,photo_file_id,shared,kind) VALUES(?,'owner',?,?,?,'fruit')",
      ).run(id!, "2026-11-" + (shared ? "25" : "24"), id!, shared!);
    }
    const app = express();
    app.use(express.json());
    app.use(
      "/v1/guild",
      createGuildRouter(() => db),
    );
    app.use(
      "/v1/guild",
      createGuildAuthRouter(() => db, settings),
    );
    app.use(
      "/v1/guild",
      createGuildCommunityRouter(() => db),
    );
    const { createGuildCatalogRouter } =
      await import("../routes/guild-catalog.routes.js");
    app.use(
      "/v1/guild",
      createGuildCatalogRouter(() => db),
    );
    const { createGuildFilmRoomRouter } =
      await import("../routes/guild-film-room.routes.js");
    app.use(
      "/v1/guild",
      createGuildFilmRoomRouter(() => db),
    );
    const { createGuildBirthdayRouter } =
      await import("../routes/guild-birthdays.routes.js");
    app.use(
      "/v1/guild",
      createGuildBirthdayRouter(() => db),
    );
    const { createGuildGamesRouter } =
      await import("../routes/guild-games.routes.js");
    app.use(
      "/v1/guild",
      createGuildGamesRouter(
        () => db,
        () => {
          throw new Error("Unexpected corpus request");
        },
      ),
    );
    app.use(
      (
        error: unknown,
        _req: import("express").Request,
        res: import("express").Response,
        next: import("express").NextFunction,
      ) => {
        if (error instanceof ZodError) {
          res.status(400).json({ code: "validation_error" });
          return;
        }
        next(error);
      },
    );
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}/v1/guild`;
    const get = (route: string, token?: string, method = "GET") =>
      fetch(base + route, {
        method,
        headers: token ? { Authorization: "Bearer " + token } : {},
      });
    assert.equal((await get("/me")).status, 401);
    assert.equal((await get("/me", podcast)).status, 401);
    assert.equal((await get("/me", tokens.owner)).status, 200);
    assert.equal(
      (await get("/admin/schema", tokens.admin)).status,
      401,
      "Guild admin must not become podcast admin",
    );
    assert.equal((await get("/admin/schema", podcast)).status, 200);
    for (const [file, who, status] of [
      ["private", "owner", 200],
      ["private", "other", 404],
      ["private", "admin", 200],
      ["private", "pending", 404],
      ["shared", "other", 200],
      ["shared", "pending", 404],
    ]) {
      const response = await get("/files/" + file, tokens[who!]);
      assert.equal(response.status, Number(status), `${who}/${file}`);
      if (status === 200) {
        assert.equal(response.headers.get("x-content-type-options"), "nosniff");
        assert.match(response.headers.get("cache-control") ?? "", /no-store/);
      }
    }
    const json = (
      route: string,
      body: unknown,
      token = tokens.owner,
      method = "PATCH",
    ) =>
      fetch(base + route, {
        method,
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
    assert.equal(
      (
        await json("/me/profile", {
          display_name: "Updated member",
          attribute: 4,
        })
      ).status,
      200,
    );
    assert.equal(
      (await json("/me/profile", { role: "admin", xp: 999999 })).status,
      400,
    );
    db.exec("UPDATE guild_members SET sheet_sealed=1 WHERE id='owner'");
    assert.equal((await json("/me/profile", { attribute: 5 })).status, 403);
    assert.equal(
      (await json("/me/profile", { bio: "Allowed biography" })).status,
      200,
    );
    assert.equal(
      (await json("/me/profile", { avatar_file_id: "private" })).status,
      403,
    );
    const sheet = (await (
      await get("/members/owner", tokens.other)
    ).json()) as Record<string, unknown>;
    assert.equal(sheet.display_name, "Updated member");
    assert.equal("phone" in sheet, false);
    assert.equal("email" in sheet, false);
    assert.equal("contacts" in sheet, false);
    const image = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l1sAAAAASUVORK5CYII=",
      "base64",
    );
    const uploadImage = async (
      purpose: string,
      token: string,
      bytes = image,
    ) => {
      const form = new FormData();
      form.set("purpose", purpose);
      form.set(
        "file",
        new Blob([new Uint8Array(bytes)], { type: "image/png" }),
        "fixture.png",
      );
      return fetch(base + "/files/upload", {
        method: "POST",
        headers: { Authorization: "Bearer " + token },
        body: form,
      });
    };
    const uploaded = await uploadImage("avatar", tokens.owner!);
    assert.equal(uploaded.status, 201, await uploaded.clone().text());
    const avatar = (await uploaded.json()) as { id: string };
    assert.equal(
      (await json("/me/profile", { avatar_file_id: avatar.id })).status,
      200,
    );
    assert.equal(
      (await json("/me/profile", { avatar_file_id: avatar.id }, tokens.other))
        .status,
      403,
    );
    assert.equal((await uploadImage("film", tokens.other!)).status, 403);
    assert.equal((await uploadImage("top5", tokens.pending!)).status, 403);
    assert.equal(
      (
        await uploadImage(
          "avatar",
          tokens.owner!,
          Buffer.from("<svg>not an allowed image</svg>"),
        )
      ).status,
      400,
    );
    const proof = await uploadImage("fruit", tokens.owner!);
    assert.equal(proof.status, 201);
    const privateUpload = (await proof.json()) as { id: string };
    assert.equal(
      (await json("/me/profile", { avatar_file_id: privateUpload.id })).status,
      403,
    );
    const registration = {
      display_name: "Invited member",
      slug: "invited",
      role: "guilder",
      status: "active",
      level: 0,
      support_months_prior: 0,
      sheet_sealed: false,
      is_host: false,
      phone: "+5511912345678",
    };
    assert.equal(
      (await json("/admin/members", registration, tokens.owner, "POST")).status,
      403,
    );
    assert.equal(
      (await json("/admin/members", registration, podcast, "POST")).status,
      401,
    );
    const registered = await json(
      "/admin/members",
      registration,
      tokens.admin,
      "POST",
    );
    assert.equal(registered.status, 201);
    const invited = (await registered.json()) as { id: string };
    assert.equal(
      db
        .prepare("SELECT count(*) n FROM guild_identities WHERE member_id=?")
        .get(invited.id)!.n,
      0,
    );
    assert.equal(
      db
        .prepare(
          "SELECT verified_at FROM guild_member_contacts WHERE member_id=?",
        )
        .get(invited.id)!.verified_at,
      null,
    );
    assert.equal(
      (
        await json(
          "/admin/members/admin",
          { ...registration, slug: "admin", role: "pending" },
          tokens.admin,
        )
      ).status,
      403,
    );
    const support = {
      member_id: "owner",
      start_date: "2026-01-01",
      end_date: "2026-02-01",
      notes: "Fixture",
    };
    assert.equal(
      (await json("/support-periods", support, tokens.owner, "POST")).status,
      403,
    );
    assert.equal(
      (await json("/support-periods", support, tokens.admin, "POST")).status,
      201,
    );
    assert.equal(
      (await get("/support-periods?member_id=owner", tokens.other)).status,
      403,
    );
    const history = (await (
      await get("/support-periods?member_id=owner", tokens.owner)
    ).json()) as { items: unknown[] };
    assert.equal(history.items.length, 1);
    assert.equal(
      (
        await json(
          "/support-periods",
          { ...support, end_date: "2025-12-31" },
          tokens.admin,
          "POST",
        )
      ).status,
      400,
    );
    db.exec(
      "INSERT INTO guild_films(id,slug,title,year) VALUES('film-one','film-one','Fixture film',2026)",
    );
    const featInput = {
      name: "Fixture feat",
      description: "Fixture achievement",
      rarity: "Comum",
      active: true,
    };
    assert.equal(
      (await json("/admin/achievements", featInput, tokens.owner, "POST"))
        .status,
      403,
    );
    assert.equal(
      (
        await json(
          "/admin/achievements",
          { ...featInput, scope: "game" },
          tokens.admin,
          "POST",
        )
      ).status,
      400,
    );
    const featResponse = await json(
      "/admin/achievements",
      featInput,
      tokens.admin,
      "POST",
    );
    assert.equal(featResponse.status, 201, await featResponse.clone().text());
    const feat = (await featResponse.json()) as { id: string };
    const awardInput = {
      member_id: "owner",
      achievement_id: feat.id,
      awarded_at: "2026-11-25",
      awarded_by: "admin",
      notes: "Fixture award",
    };
    assert.equal(
      (
        await json(
          "/admin/member-achievements",
          awardInput,
          tokens.owner,
          "POST",
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await json(
          "/admin/member-achievements",
          { ...awardInput, awarded_by: "owner" },
          tokens.admin,
          "POST",
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await json(
          "/admin/member-achievements",
          awardInput,
          tokens.admin,
          "POST",
        )
      ).status,
      201,
    );
    assert.equal(
      (
        await json(
          "/admin/member-achievements",
          awardInput,
          tokens.admin,
          "POST",
        )
      ).status,
      409,
    );
    const awards = (await (
      await get("/member-achievements?member_id=owner")
    ).json()) as { items: unknown[] };
    assert.equal(awards.items.length, 1);
    const filmInput = {
      title: "New catalog film",
      slug: "new-catalog-film",
      year: 2026,
      synopsis: "Fixture",
      runtime: 90,
      tmdb_id: 0,
    };
    assert.equal(
      (await json("/films", filmInput, tokens.owner, "POST")).status,
      403,
    );
    const filmResponse = await json("/films", filmInput, tokens.admin, "POST");
    assert.equal(filmResponse.status, 201, await filmResponse.clone().text());
    const catalogFilm = (await filmResponse.json()) as { id: string };
    const sessionInput = {
      film_id: catalogFilm.id,
      selected_by: "owner",
      pitch: "Fixture pitch",
      status: "proximo",
    };
    assert.equal(
      (await json("/film-sessions", sessionInput, tokens.admin, "POST")).status,
      201,
    );
    assert.equal(
      (await json("/film-sessions", sessionInput, tokens.admin, "POST")).status,
      409,
    );
    const vote = {
      member_id: "owner",
      film_id: "film-one",
      rating: 8.5,
      comment: "Fixture review",
    };
    assert.equal(
      (
        await json(
          "/film-reviews",
          { ...vote, rating: 8.3 },
          tokens.owner,
          "POST",
        )
      ).status,
      400,
    );
    assert.equal(
      (await json("/film-reviews", vote, tokens.other, "POST")).status,
      403,
    );
    const voted = await json("/film-reviews", vote, tokens.owner, "POST");
    assert.equal(voted.status, 201);
    const review = (await voted.json()) as { id: string };
    assert.equal(
      db.prepare("SELECT xp FROM guild_members WHERE id='owner'").get()!.xp,
      10,
    );
    db.prepare(
      "UPDATE guild_film_reviews SET rating_original_five=4 WHERE id=?",
    ).run(review.id);
    assert.equal(
      (
        await json(
          "/film-reviews/" + review.id,
          { ...vote, rating: 9 },
          tokens.owner,
        )
      ).status,
      200,
    );
    assert.equal(
      db
        .prepare(
          "SELECT rating_original_five FROM guild_film_reviews WHERE id=?",
        )
        .get(review.id)!.rating_original_five,
      4,
    );
    assert.equal(
      (await get("/film-reviews/" + review.id, tokens.admin, "DELETE")).status,
      204,
    );
    assert.equal(
      (await json("/film-reviews", vote, tokens.owner, "POST")).status,
      201,
    );
    assert.equal(
      db.prepare("SELECT xp FROM guild_members WHERE id='owner'").get()!.xp,
      10,
    );
    assert.equal(
      db
        .prepare(
          "SELECT count(*) n FROM guild_xp_ledger WHERE member_id='owner' AND event_key='filmao@film-one'",
        )
        .get()!.n,
      1,
    );
    assert.equal((await get("/film-club")).status, 401);
    assert.equal(
      (await get("/film-club/film-one", tokens.pending)).status,
      200,
    );
    assert.equal(
      (
        await json(
          "/film-club/film-one",
          { action: "say", body: "Not approved", phase: "antes" },
          tokens.pending,
          "POST",
        )
      ).status,
      403,
    );
    const said = await json(
      "/film-club/film-one",
      { action: "say", body: "Fixture scene", phase: "durante", moment: 12 },
      tokens.owner,
      "POST",
    );
    assert.equal(said.status, 200, await said.clone().text());
    const room = (await said.json()) as {
      version: string;
      messages: { id: string }[];
      me: { minute: number };
    };
    assert.equal(room.me.minute, 12);
    assert.equal(room.messages.length, 1);
    const original = room.messages[0]!.id;
    const same = (await (
      await get("/film-club/film-one?v=" + room.version, tokens.owner)
    ).json()) as { same: boolean };
    assert.equal(same.same, true);
    assert.equal(
      (
        await json(
          "/film-club/film-one",
          { action: "say", body: "Too fast" },
          tokens.owner,
          "POST",
        )
      ).status,
      429,
    );
    assert.equal(
      (
        await json(
          "/film-club/film-one",
          { action: "remove", id: original },
          tokens.other,
          "POST",
        )
      ).status,
      403,
    );
    const replied = await json(
      "/film-club/film-one",
      {
        action: "say",
        body: "Fixture reply",
        phase: "antes",
        reply_to: original,
      },
      tokens.other,
      "POST",
    );
    assert.equal(replied.status, 200);
    assert.equal(
      db
        .prepare(
          "SELECT phase FROM guild_film_discussions WHERE member_id='other'",
        )
        .get()!.phase,
      "durante",
    );
    assert.equal(
      (
        await json(
          "/film-club/film-one",
          { action: "react", id: original, emoji: "🐉" },
          tokens.other,
          "POST",
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await json(
          "/film-club/film-one",
          { action: "remove", id: original },
          tokens.owner,
          "POST",
        )
      ).status,
      200,
    );
    const moderated = (await (
      await get("/film-club/film-one", tokens.other)
    ).json()) as { messages: { id: string; removed: boolean; body: string }[] };
    const placeholder = moderated.messages.find(
      (message) => message.id === original,
    );
    assert.equal(placeholder?.removed, true);
    assert.equal(placeholder?.body, "");
    const { birthdayClock, validBirthday } =
      await import("../guild/birthdays.js");
    assert.equal(validBirthday("02-29"), true);
    assert.equal(validBirthday("02-30"), false);
    assert.equal(
      birthdayClock(new Date("2026-11-25T02:59:59Z")).day,
      "2026-11-24",
    );
    assert.equal(
      (
        await json(
          "/birthdays/date",
          { md: "02-30", hidden: false },
          tokens.owner,
          "POST",
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await json(
          "/birthdays/date",
          { md: birthdayClock().md, hidden: false },
          tokens.owner,
          "POST",
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await json(
          "/birthdays/wish",
          { recipient: "owner", body: "Happy fixture birthday" },
          tokens.other,
          "POST",
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await json(
          "/birthdays/wish",
          { recipient: "owner", body: "Updated fixture birthday" },
          tokens.other,
          "POST",
        )
      ).status,
      200,
    );
    assert.equal(
      db
        .prepare(
          "SELECT count(*) n FROM guild_birthday_wishes WHERE recipient='owner' AND author='other'",
        )
        .get()!.n,
      1,
    );
    assert.equal(
      (
        await json(
          "/birthdays/date",
          { md: birthdayClock().md, hidden: true },
          tokens.owner,
          "POST",
        )
      ).status,
      200,
    );
    const hidden = (await (
      await get("/birthdays/wishes?recipient=owner", tokens.other)
    ).json()) as { items: unknown[] };
    assert.equal(hidden.items.length, 0);
    assert.equal(
      (
        await json(
          "/birthdays/wish",
          { recipient: "owner", body: "Hidden wall" },
          tokens.other,
          "POST",
        )
      ).status,
      400,
    );
    const games = Array.from({ length: 5 }, (_, index) => ({
      id: String(index),
      name: "Game " + index,
      source: "custom",
      platforms: ["PC"],
    }));
    const created = await json(
      "/top5",
      { name: "My games", games },
      tokens.owner,
      "POST",
    );
    assert.equal(created.status, 201);
    const entry = (await created.json()) as Record<string, unknown>;
    db.prepare(
      "UPDATE guild_top5_entries SET legacy_id='old-list',legacy_created_at='2020-01-01' WHERE id=?",
    ).run(String(entry.id));
    assert.equal(
      (await json("/top5/old-list", { name: "Edited", games }, tokens.other))
        .status,
      403,
    );
    assert.equal(
      (await json("/top5/old-list", { name: "Edited", games }, tokens.admin))
        .status,
      200,
    );
    const legacy = (await (await get("/top5/old-list")).json()) as Record<
      string,
      unknown
    >;
    assert.equal(legacy.legacy_created_at, "2020-01-01");
    assert.equal(
      (
        await json(
          "/top5",
          { name: "Bad count", games: games.slice(0, 4) },
          tokens.owner,
          "POST",
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await json(
          "/top5",
          { name: "Duplicates", games: Array(5).fill(games[0]) },
          tokens.owner,
          "POST",
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await json(
          "/top5",
          { name: "Bad URL", games, photo_url: "javascript:alert(1)" },
          tokens.owner,
          "POST",
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await json(
          "/top5/" + entry.id,
          { name: "Pending", games },
          tokens.pending,
        )
      ).status,
      403,
    );
    assert.equal(
      (await get("/top5/" + entry.id, tokens.other, "DELETE")).status,
      403,
    );
    assert.equal(
      (await get("/top5/" + entry.id, tokens.owner, "DELETE")).status,
      403,
    );
    assert.equal(
      (await get("/top5/" + entry.id, tokens.admin, "DELETE")).status,
      204,
    );
    assert.equal(
      db.prepare("SELECT count(*) n FROM guild_top5_entries").get()!.n,
      0,
    );
    assert.equal((await get("/games/desafio", podcast)).status, 401);
    assert.equal((await get("/games/desafio", tokens.pending)).status, 403);
    assert.equal((await get("/games/trivia", tokens.owner)).status, 403);
    const started = (await (
      await get("/games/desafio", tokens.owner)
    ).json()) as { day: string; version: number };
    const command = {
        day: started.day,
        expectedVersion: started.version,
        requestId: randomUUID(),
        move: { approach: "mental", ability: null },
      },
      otherCommand = { ...command, requestId: randomUUID() };
    const moves = await Promise.all([
      json("/games/desafio", command, tokens.owner, "POST"),
      json("/games/desafio", otherCommand, tokens.owner, "POST"),
    ]);
    assert.deepEqual(moves.map((r) => r.status).sort(), [200, 409]);
    const winner = moves.findIndex((r) => r.status === 200),
      firstMove = await moves[winner]!.json(),
      winningCommand = winner === 0 ? command : otherCommand,
      repeated = await (
        await json("/games/desafio", winningCommand, tokens.owner, "POST")
      ).json();
    assert.deepEqual(repeated, firstMove);
    assert.equal(
      db
        .prepare(
          "SELECT count(*) n FROM guild_xp_ledger WHERE member_id='owner' AND event_key=?",
        )
        .get("desafio@" + started.day)!.n,
      1,
    );
    assert.equal(
      fs.existsSync(path.join(directory, "unused.sqlite")),
      false,
      "inactive games must not open an unrelated database",
    );
    assert.equal((await get("/auth/logout", tokens.owner, "POST")).status, 204);
    assert.equal((await get("/me", tokens.owner)).status, 401);
    db.exec("UPDATE guild_members SET status='blocked' WHERE id='other'");
    assert.equal((await get("/files/shared", tokens.other)).status, 401);
    console.log(
      "Guild HTTP verified: separate podcast/member credentials, private/shared proof authorization, blocked members, profile locks/privacy, Top5 ownership/validation/legacy history and logout revocation.",
    );
  } finally {
    if (server)
      await new Promise<void>((resolve, reject) =>
        server!.close((error) => (error ? reject(error) : resolve())),
      );
    db.close();
    process.chdir(cwd);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
