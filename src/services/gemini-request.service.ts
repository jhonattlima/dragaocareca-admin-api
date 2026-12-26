export type GeminiRequestDependencies = {
  fetcher?: typeof fetch;
  wait?: (milliseconds: number) => Promise<void>;
  fallbackRetryDelayMs?: number;
  maximumRetryDelayMs?: number;
  onRetry?: (milliseconds: number) => void;
};

const waitFor = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

const getRetryDelayMs = (response: Response, fallbackMs: number, maximumMs: number): number => {
  const retryAfterHeader = response.headers.get("retry-after");
  if (!retryAfterHeader?.trim()) {
    return fallbackMs;
  }

  const retryAfterSeconds = Number(retryAfterHeader);
  if (!Number.isFinite(retryAfterSeconds) || retryAfterSeconds < 0) return fallbackMs;
  return Math.min(Math.ceil(retryAfterSeconds * 1_000), maximumMs);
};

/** Retry one transient Gemini availability failure; quota/auth errors pass through to fallback. */
export const fetchGeminiWithAvailabilityRetry = async (
  input: RequestInfo | URL,
  init: RequestInit,
  dependencies: GeminiRequestDependencies = {},
): Promise<Response> => {
  const fetcher = dependencies.fetcher ?? fetch;
  const wait = dependencies.wait ?? waitFor;
  const fallbackRetryDelayMs = dependencies.fallbackRetryDelayMs ?? 1_000;
  const maximumRetryDelayMs = dependencies.maximumRetryDelayMs ?? 5_000;

  const firstResponse = await fetcher(input, init);
  if (firstResponse.status !== 503) {
    return firstResponse;
  }

  const retryDelayMs = getRetryDelayMs(firstResponse, fallbackRetryDelayMs, maximumRetryDelayMs);
  dependencies.onRetry?.(retryDelayMs);
  await wait(retryDelayMs);
  return fetcher(input, init);
};
