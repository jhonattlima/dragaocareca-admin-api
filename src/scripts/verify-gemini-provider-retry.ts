import assert from "node:assert/strict";
import { fetchGeminiWithAvailabilityRetry } from "../services/gemini-request.service";

const response = (status: number, headers?: HeadersInit): Response => new Response(null, { status, headers });

const verifyTransientUnavailableRetriesOnce = async (): Promise<void> => {
  let calls = 0;
  const delays: number[] = [];
  const result = await fetchGeminiWithAvailabilityRetry("https://example.test/generate", {}, {
    fetcher: async () => {
      calls += 1;
      return calls === 1 ? response(503, { "retry-after": "20" }) : response(200);
    },
    wait: async (milliseconds) => { delays.push(milliseconds); },
    maximumRetryDelayMs: 5_000,
  });

  assert.equal(result.status, 200);
  assert.equal(calls, 2, "a transient Gemini 503 should get exactly one retry");
  assert.deepEqual(delays, [5_000], "Retry-After must respect the configured delay ceiling");
};

const verifyQuotaErrorsPassThrough = async (): Promise<void> => {
  let calls = 0;
  let waited = false;
  const result = await fetchGeminiWithAvailabilityRetry("https://example.test/generate", {}, {
    fetcher: async () => {
      calls += 1;
      return response(429);
    },
    wait: async () => { waited = true; },
  });

  assert.equal(result.status, 429);
  assert.equal(calls, 1, "quota failures must go directly to the configured fallback");
  assert.equal(waited, false);
};

const verifyPersistentUnavailableStopsAfterRetry = async (): Promise<void> => {
  let calls = 0;
  const delays: number[] = [];
  const result = await fetchGeminiWithAvailabilityRetry("https://example.test/generate", {}, {
    fetcher: async () => {
      calls += 1;
      return response(503);
    },
    wait: async (milliseconds) => { delays.push(milliseconds); },
  });

  assert.equal(result.status, 503);
  assert.equal(calls, 2, "persistent provider failure must stop after the single retry");
  assert.deepEqual(delays, [1_000], "a missing Retry-After header should use the bounded fallback delay");
};

const main = async (): Promise<void> => {
  await verifyTransientUnavailableRetriesOnce();
  await verifyQuotaErrorsPassThrough();
  await verifyPersistentUnavailableStopsAfterRetry();
  console.log("Gemini transient availability retry and quota pass-through verified");
};

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
