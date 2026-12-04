import { migrateGuildConsolidation } from "../database/migrations/guild-consolidation";
import { migrateGuildTavern } from "../database/migrations/guild-tavern";
import { migrateGuildUploads } from "../database/migrations/guild-uploads";
import { migrateGuildQuestArt } from "../database/migrations/guild-quest-art";
import { migrateGuildAccountLinks } from "../database/migrations/guild-account-links";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import jwt from "jsonwebtoken";
import { migrateGuildFoundation } from "../database/migrations/guild-foundation";
import {
  guildAuthReady,
  migrateGuildAuth,
} from "../database/migrations/guild-auth";
import {
  authenticateGuildSession,
  finishGuildOidc,
  startGuildOidc,
  startGuildAccountLink,
  issueGuildSession,
  guildDigest,
  GuildAuthError,
  type GuildAuthSettings,
  type GuildProvider,
} from "../guild/auth";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const settings: GuildAuthSettings = {
  allowedOrigins: ["https://guild.example"],
  sessionSeconds: 3600,
  telegram: { clientId: "12345", clientSecret: "synthetic-telegram-secret" },
  google: {
    clientId: "google-fixture",
    clientSecret: "synthetic-google-secret",
  },
};
const member = "m".repeat(15);
function fixture() {
  const db = new DatabaseSync(":memory:");
  migrateGuildFoundation(db);
  assert.equal(guildAuthReady(db), false);
  assert.equal(migrateGuildAuth(db).applied, true);
  assert.equal(migrateGuildAuth(db).applied, false);
  db.prepare(
    "INSERT INTO guild_members(id,display_name,slug,role,status) VALUES(?,'Fixture member','fixture','guilder','active')",
  ).run(member);
  db.prepare(
    "INSERT INTO guild_member_contacts(id,member_id,kind,normalized_value,purpose) VALUES('phone-contact',?,'phone','+5511987654321','login-contact')",
  ).run(member);
  return db;
}
function flow(db: DatabaseSync, provider: GuildProvider = "telegram") {
  const verifier = randomBytes(32).toString("base64url");
  const result = startGuildOidc(db, settings, {
    provider,
    redirectUri:
      "https://guild.example" +
      (provider === "telegram" ? "/auth/telegram/callback" : "/auth/callback"),
    codeChallenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  return {
    start: result,
    nonce: new URL(result.authorizationUrl).searchParams.get("nonce")!,
    input: {
      flowId: result.flowId,
      state: result.state,
      verifier,
      code: "valid-one-time-code",
    },
  };
}
function providerRequest(
  nonce: string,
  override: Record<string, unknown> = {},
  provider: GuildProvider = "telegram",
  wrongKey = false,
): typeof fetch {
  const now = Math.floor(Date.now() / 1000);
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/token")) {
      assert.equal(init?.method, "POST");
      assert.equal(init?.redirect, "error");
      const params = new URLSearchParams(String(init?.body));
      assert.equal(params.get("grant_type"), "authorization_code");
      const payload = {
        iss:
          provider === "telegram"
            ? "https://oauth.telegram.org"
            : "https://accounts.google.com",
        aud: settings[provider].clientId,
        sub: provider + "-subject",
        iat: now,
        exp: now + 3600,
        nonce,
        phone_number: "5511987654321",
        phone_number_verified: true,
        email: "new.member@example.invalid",
        email_verified: true,
        name: "New member",
        ...override,
      };
      return Response.json({
        id_token: jwt.sign(
          payload,
          wrongKey ? other.privateKey : keys.privateKey,
          { algorithm: "RS256", keyid: "fixture-key" },
        ),
      });
    }
    if (url.includes("jwks") || url.endsWith("/certs"))
      return Response.json({
        keys: [
          {
            ...keys.publicKey.export({ format: "jwk" }),
            kid: "fixture-key",
            use: "sig",
            alg: "RS256",
          },
        ],
      });
    throw new Error("Unexpected external call");
  }) as typeof fetch;
}
async function main() {
  let db = fixture();
  try {
    const f = flow(db);
    assert.throws(
      () =>
        startGuildOidc(db, settings, {
          provider: "telegram",
          redirectUri: "https://evil.example/auth/telegram/callback",
          codeChallenge: "a".repeat(43),
        }),
      /invalid_callback/,
    );
    await assert.rejects(
      () =>
        finishGuildOidc(
          db,
          settings,
          { ...f.input, state: "wrong-state" },
          providerRequest(f.nonce),
        ),
      /invalid_login_flow/,
    );
    await assert.rejects(
      () =>
        finishGuildOidc(
          db,
          settings,
          { ...f.input, verifier: "b".repeat(43) },
          providerRequest(f.nonce),
        ),
      /invalid_pkce/,
    );
    assert.equal(
      db
        .prepare("SELECT claimed_at FROM guild_oauth_flows WHERE id=?")
        .get(f.start.flowId)!.claimed_at,
      null,
    );
    const auth = await finishGuildOidc(
      db,
      settings,
      f.input,
      providerRequest(f.nonce),
    );
    assert.ok(/^guild_[A-Za-z0-9_-]{43}$/.test(auth.token));
    assert.equal(auth.record.id, member);
    assert.ok(Array.isArray(auth.record.abilities));
    assert.equal(
      authenticateGuildSession(db, "Bearer " + auth.token).id,
      member,
    );
    assert.notEqual(
      db.prepare("SELECT verified_at FROM guild_member_contacts").get()!
        .verified_at,
      null,
    );
    assert.notEqual(
      db.prepare("SELECT token_hash FROM guild_sessions").get()!.token_hash,
      auth.token,
    );
    await assert.rejects(
      () => finishGuildOidc(db, settings, f.input, providerRequest(f.nonce)),
      /invalid_login_flow/,
    );
    assert.throws(
      () =>
        authenticateGuildSession(
          db,
          "Bearer " +
            jwt.sign(
              { email: "operator@example.invalid" },
              "synthetic-podcast-secret",
            ),
        ),
      /member_authentication_required/,
    );
    db.prepare("UPDATE guild_sessions SET revoked_at=? WHERE token_hash=?").run(
      new Date().toISOString(),
      guildDigest(auth.token),
    );
    assert.throws(
      () => authenticateGuildSession(db, "Bearer " + auth.token),
      /member_session_expired/,
    );
  } finally {
    db.close();
  }
  for (const patch of [
    { nonce: "wrong" },
    { aud: "wrong-audience" },
    { iss: "https://evil.example" },
    { exp: 1 },
    { phone_number_verified: false },
  ]) {
    db = fixture();
    try {
      const f = flow(db);
      await assert.rejects(
        () =>
          finishGuildOidc(
            db,
            settings,
            f.input,
            providerRequest(f.nonce, patch),
          ),
        GuildAuthError,
      );
      assert.equal(
        db.prepare("SELECT COUNT(*) n FROM guild_sessions").get()!.n,
        0,
      );
    } finally {
      db.close();
    }
  }
  db = fixture();
  try {
    const f = flow(db);
    await assert.rejects(
      () =>
        finishGuildOidc(
          db,
          settings,
          f.input,
          providerRequest(f.nonce, {}, "telegram", true),
        ),
      /invalid_provider_token/,
    );
  } finally {
    db.close();
  }
  db = fixture();
  try {
    db.exec("UPDATE guild_members SET status='blocked'");
    const f = flow(db);
    await assert.rejects(
      () => finishGuildOidc(db, settings, f.input, providerRequest(f.nonce)),
      /member_unavailable/,
    );
  } finally {
    db.close();
  }
  db = fixture();
  try {
    db.exec(
      "INSERT INTO guild_members(id,display_name,slug,role,status) VALUES('other','Other','other','guilder','active'); INSERT INTO guild_member_contacts(id,member_id,kind,normalized_value,purpose) VALUES('ambiguous','other','phone','+551187654321','login-contact');",
    );
    const f = flow(db);
    await assert.rejects(
      () => finishGuildOidc(db, settings, f.input, providerRequest(f.nonce)),
      /ambiguous_contact/,
    );
  } finally {
    db.close();
  }
  db = fixture();
  try {
    const f = flow(db, "google");
    const result = await finishGuildOidc(
      db,
      settings,
      f.input,
      providerRequest(f.nonce, {}, "google"),
    );
    assert.equal(result.record.role, "pending");
    assert.notEqual(result.record.id, member);
    db.prepare("UPDATE guild_members SET status='blocked' WHERE id=?").run(
      result.record.id!,
    );
    assert.throws(
      () => authenticateGuildSession(db, "Bearer " + result.token),
      /member_session_expired/,
    );
  } finally {
    db.close();
  }
  db = fixture();
  try {
    const result = issueGuildSession(db, member, settings);
    db.prepare(
      "UPDATE guild_sessions SET created_at='2020-01-01',expires_at='2020-01-02' WHERE token_hash=?",
    ).run(guildDigest(result.token));
    assert.throws(
      () => authenticateGuildSession(db, "Bearer " + result.token),
      /member_session_expired/,
    );
  } finally {
    db.close();
  }
  for (const scenario of [
    "success",
    "different-session",
    "revoked",
    "already-owned",
  ]) {
    db = fixture();
    try {
      migrateGuildUploads(db);
      migrateGuildQuestArt(db);
      assert.equal(migrateGuildAccountLinks(db).applied, true);
      assert.equal(migrateGuildAccountLinks(db).applied, false);
      migrateGuildTavern(db);
      migrateGuildConsolidation(db);
      const original = issueGuildSession(db, member, settings),
        authorization = "Bearer " + original.token,
        principal = authenticateGuildSession(db, authorization),
        verifier = randomBytes(32).toString("base64url");
      const linked = startGuildAccountLink(db, settings, principal, {
        provider: "google",
        redirectUri: "https://guild.example/auth/callback",
        codeChallenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
      });
      const nonce = new URL(linked.authorizationUrl).searchParams.get("nonce")!;
      const finish = {
        flowId: linked.flowId,
        state: linked.state,
        code: "synthetic-code",
        verifier,
      };
      let bearer = authorization;
      if (scenario === "different-session")
        bearer = "Bearer " + issueGuildSession(db, member, settings).token;
      if (scenario === "revoked")
        db.prepare("UPDATE guild_sessions SET revoked_at=? WHERE id=?").run(
          new Date().toISOString(),
          principal.sessionId,
        );
      if (scenario === "already-owned")
        db.exec(
          "INSERT INTO guild_members(id,display_name,slug,role,status) VALUES('other-link','Other','other-link','guilder','active'); INSERT INTO guild_identities(id,member_id,provider,subject,verified_at) VALUES('other-identity','other-link','google','google-fixture-link','2026-11-25T00:00:00Z');",
        );
      const invoke = () =>
        finishGuildOidc(
          db,
          settings,
          finish,
          providerRequest(
            nonce,
            {
              sub: "google-fixture-link",
              email: "different-contact@example.invalid",
            },
            "google",
          ),
          bearer,
        );
      if (scenario === "success") {
        const result = await invoke();
        assert.equal(result.record.id, member);
        assert.equal(
          db.prepare("SELECT count(*) n FROM guild_members").get()!.n,
          1,
        );
        assert.equal(
          db
            .prepare(
              "SELECT member_id FROM guild_identities WHERE provider='google'",
            )
            .get()!.member_id,
          member,
        );
        assert.throws(
          () =>
            startGuildAccountLink(db, settings, principal, {
              provider: "google",
              redirectUri: "https://guild.example/auth/callback",
              codeChallenge: "a".repeat(43),
            }),
          /provider_already_linked/,
        );
        await assert.rejects(invoke, /invalid_login_flow/);
        const login = flow(db, "google");
        const returning = await finishGuildOidc(
          db,
          settings,
          login.input,
          providerRequest(
            login.nonce,
            {
              sub: "google-fixture-link",
              email: "different-contact@example.invalid",
            },
            "google",
          ),
        );
        assert.equal(returning.record.id, member);
      } else {
        await assert.rejects(
          invoke,
          scenario === "revoked"
            ? /member_session_expired/
            : scenario === "already-owned"
              ? /identity_already_linked/
              : /invalid_account_link/,
        );
        assert.equal(
          db
            .prepare(
              "SELECT count(*) n FROM guild_identities WHERE member_id=?",
            )
            .get(member)!.n,
          0,
        );
      }
      assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    } finally {
      db.close();
    }
  }
  console.log(
    "Guild auth verified: additive migration, signed OIDC/PKCE/nonce, replay rejection, contact ambiguity, blocked/pending accounts, opaque revocable sessions and podcast-token rejection.",
  );
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
