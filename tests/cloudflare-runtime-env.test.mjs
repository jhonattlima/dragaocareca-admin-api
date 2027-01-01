import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const helper = path.resolve("ops/configure-cloudflare-runtime-env.py");
const releaseWorkflow = path.resolve(".github/workflows/admin-api-release.yml");
const candidateDeployScript = path.resolve("ops/deploy-admin-api-candidate.sh");

const runHelper = (envFile, credentials = {}) => spawnSync("python3", [helper], {
  encoding: "utf8",
  env: {
    ...process.env,
    CLOUDFLARE_RUNTIME_ENV_FILE: envFile,
    CLOUDFLARE_ACCOUNT_ID: "",
    CLOUDFLARE_API_TOKEN: "",
    ...credentials,
  },
});

test("Cloudflare runtime env updater leaves config untouched without credentials", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "dc-cloudflare-env-"));
  try {
    const envFile = path.join(directory, "api.env");
    const original = "EPISODE_TRANSCRIPTION_PROVIDER=groq\nGROQ_API_KEY=keep-this\n";
    await fs.writeFile(envFile, original, { mode: 0o600 });
    const result = runHelper(envFile);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(await fs.readFile(envFile, "utf8"), original);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("Cloudflare runtime env updater rejects a partial secret pair without mutation", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "dc-cloudflare-env-"));
  try {
    const envFile = path.join(directory, "api.env");
    const original = "EPISODE_TRANSCRIPTION_PROVIDER=groq\nGROQ_API_KEY=keep-this\n";
    await fs.writeFile(envFile, original, { mode: 0o600 });
    const result = runHelper(envFile, { CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Both Cloudflare production credentials/u);
    assert.equal(await fs.readFile(envFile, "utf8"), original);
    assert.doesNotMatch(result.stderr, /0123456789abcdef/u);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("Cloudflare runtime env updater rejects an invalid account ID without mutation", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "dc-cloudflare-env-"));
  try {
    const envFile = path.join(directory, "api.env");
    const original = "EPISODE_TRANSCRIPTION_PROVIDER=groq\nGROQ_API_KEY=keep-this\n";
    await fs.writeFile(envFile, original, { mode: 0o600 });
    const result = runHelper(envFile, {
      CLOUDFLARE_ACCOUNT_ID: "not-a-cloudflare-account-id",
      CLOUDFLARE_API_TOKEN: "offline-token-value",
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /invalid format/u);
    assert.equal(await fs.readFile(envFile, "utf8"), original);
    assert.doesNotMatch(result.stderr, /not-a-cloudflare-account-id/u);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("Cloudflare runtime env updater rejects a missing runtime env file", () => {
  const result = runHelper(path.join(os.tmpdir(), "missing-cloudflare-api.env"), {
    CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
    CLOUDFLARE_API_TOKEN: "offline-token-value",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Could not read the private API runtime env file/u);
  assert.doesNotMatch(result.stderr, /offline-token-value/u);
});

test("Cloudflare runtime env updater rejects a multiline token without mutation", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "dc-cloudflare-env-"));
  try {
    const envFile = path.join(directory, "api.env");
    const original = "EPISODE_TRANSCRIPTION_PROVIDER=groq\nGROQ_API_KEY=keep-this\n";
    await fs.writeFile(envFile, original, { mode: 0o600 });
    const token = "offline-token\nremote-script-injection";
    const result = runHelper(envFile, {
      CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
      CLOUDFLARE_API_TOKEN: token,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /unsupported newline/u);
    assert.equal(await fs.readFile(envFile, "utf8"), original);
    assert.doesNotMatch(result.stderr, /remote-script-injection/u);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("Cloudflare runtime env updater atomically sets provider and preserves unrelated settings", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "dc-cloudflare-env-"));
  try {
    const envFile = path.join(directory, "api.env");
    const original = "EPISODE_TRANSCRIPTION_PROVIDER=groq\nGROQ_API_KEY=keep-this\nCUSTOM_SETTING=preserve\n";
    await fs.writeFile(envFile, original, { mode: 0o644 });
    const result = runHelper(envFile, {
      CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
      CLOUDFLARE_API_TOKEN: "offline-token-value",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /installed securely/u);
    assert.doesNotMatch(result.stdout + result.stderr, /(?:0123456789abcdef|offline-token)/u);
    const updated = await fs.readFile(envFile, "utf8");
    assert.match(updated, /^EPISODE_TRANSCRIPTION_PROVIDER=cloudflare$/mu);
    assert.match(updated, /^CLOUDFLARE_ACCOUNT_ID=0123456789abcdef0123456789abcdef$/mu);
    assert.match(updated, /^CLOUDFLARE_API_TOKEN=offline-token-value$/mu);
    assert.match(updated, /^GROQ_API_KEY=keep-this$/mu);
    assert.match(updated, /^CUSTOM_SETTING=preserve$/mu);
    assert.equal((updated.match(/^CLOUDFLARE_API_TOKEN=/gmu) ?? []).length, 1);
    assert.equal((await fs.stat(envFile)).mode & 0o777, 0o600);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("release workflow transports Cloudflare credentials into the helper without exporting them to deploy subprocesses", async () => {
  const workflow = await fs.readFile(releaseWorkflow, "utf8");
  const deployScript = await fs.readFile(candidateDeployScript, "utf8");
  assert.match(workflow, /printf '%s' "\$CLOUDFLARE_ACCOUNT_ID" \| base64 -w 0/u);
  assert.match(workflow, /printf '%s' "\$CLOUDFLARE_API_TOKEN" \| base64 -w 0/u);
  assert.match(workflow, /scp .*ops\/deploy-admin-api-candidate\.sh/u);
  assert.match(workflow, /bash \/srv\/dragaocareca\/admin-api-standalone\/deploy-admin-api-candidate\.sh/u);

  assert.match(deployScript, /read -r CLOUDFLARE_ACCOUNT_ID_B64/u);
  assert.match(deployScript, /read -r CLOUDFLARE_API_TOKEN_B64/u);
  assert.match(deployScript, /cf_account_id="\$\(printf '%s' "\$CLOUDFLARE_ACCOUNT_ID_B64" \| base64 --decode\)"/u);
  assert.match(deployScript, /cf_api_token="\$\(printf '%s' "\$CLOUDFLARE_API_TOKEN_B64" \| base64 --decode\)"/u);
  const unsetIndex = deployScript.indexOf("unset CLOUDFLARE_ACCOUNT_ID_B64 CLOUDFLARE_API_TOKEN_B64");
  const dockerIndex = deployScript.indexOf("docker login ghcr.io", unsetIndex);
  const helperIndex = deployScript.indexOf('CLOUDFLARE_ACCOUNT_ID="$cf_account_id"', unsetIndex);
  assert.ok(unsetIndex > 0, "transport variables are removed after decode");
  assert.ok(dockerIndex > unsetIndex, "deploy subprocesses start after transport cleanup");
  assert.ok(helperIndex > unsetIndex, "helper receives credentials explicitly from shell-only variables");
  assert.doesNotMatch(deployScript, /export .*CLOUDFLARE/u, "Cloudflare values are never exported to deploy subprocesses");
});
