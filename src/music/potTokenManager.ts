import type { Logger } from "../utils/logger.js";

const DEFAULT_RETRY_DELAY_MS = 15_000;
const MIN_REFRESH_DELAY_MS = 60_000;
const EXPIRY_LEAD_TIME_MS = 300_000;

export interface PotTokenPair {
  poToken: string;
  visitorData: string;
  expiresAtMs: number | null;
}

export interface PotTokenManagerDeps {
  potProviderUrl: string;
  lavalinkBaseUrl: string;
  lavalinkPassword: string;
  refreshIntervalMs: number;
  retryDelayMs?: number;
  logger: Logger;
  fetchFn?: typeof fetch;
  nowFn?: () => number;
}

interface GetPotResponsePayload {
  poToken?: unknown;
  contentBinding?: unknown;
  expiresAt?: unknown;
}

function parseExpiresAt(raw: unknown): number | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

export async function fetchYouTubeVisitorData(fetchFn: typeof fetch = fetch): Promise<string> {
  const res = await fetchFn("https://www.youtube.com/youtubei/v1/visitor_id?prettyPrint=false", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      context: {
        client: {
          clientName: "MWEB",
          clientVersion: "2.20250304.01.00",
        },
      },
    }),
  });

  if (!res.ok) {
    throw new Error(`YouTube visitor_id request failed with HTTP ${res.status}`);
  }

  const data = (await res.json()) as { responseContext?: { visitorData?: unknown } };
  const visitorData =
    typeof data?.responseContext?.visitorData === "string"
      ? data.responseContext.visitorData.trim()
      : "";

  if (!visitorData) {
    throw new Error("YouTube visitor_id response did not contain visitorData");
  }

  return visitorData;
}

async function requestPotEndpoint(
  baseUrl: string,
  fetchFn: typeof fetch,
  body: Record<string, unknown>,
): Promise<GetPotResponsePayload> {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const res = await fetchFn(`${cleanBase}/get_pot`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `poToken provider /get_pot failed (${res.status})${text ? `: ${text.slice(0, 200)}` : ""}`,
    );
  }

  return (await res.json()) as GetPotResponsePayload;
}

export async function mintPotToken(
  potProviderUrl: string,
  fetchFn: typeof fetch = fetch,
  bypassCache = false,
): Promise<PotTokenPair> {
  let firstError: unknown = null;
  try {
    const first = await requestPotEndpoint(potProviderUrl, fetchFn, {
      bypass_cache: bypassCache,
    });
    const poToken = typeof first.poToken === "string" ? first.poToken.trim() : "";
    const contentBinding =
      typeof first.contentBinding === "string" ? first.contentBinding.trim() : "";

    if (poToken && contentBinding) {
      return {
        poToken,
        visitorData: contentBinding,
        expiresAtMs: parseExpiresAt(first.expiresAt),
      };
    }
  } catch (error) {
    firstError = error;
  }

  const visitorData = await fetchYouTubeVisitorData(fetchFn);
  const bound = await requestPotEndpoint(potProviderUrl, fetchFn, {
    content_binding: visitorData,
    bypass_cache: true,
  });

  const poToken = typeof bound.poToken === "string" ? bound.poToken.trim() : "";
  const resolvedVisitorData =
    typeof bound.contentBinding === "string" && bound.contentBinding.trim()
      ? bound.contentBinding.trim()
      : visitorData;

  if (!poToken) {
    const reason =
      firstError instanceof Error ? ` (initial attempt: ${firstError.message})` : "";
    throw new Error(`poToken provider did not return a poToken${reason}`);
  }

  return {
    poToken,
    visitorData: resolvedVisitorData,
    expiresAtMs: parseExpiresAt(bound.expiresAt),
  };
}

export async function pushPotToLavalink(
  lavalinkBaseUrl: string,
  lavalinkPassword: string,
  pair: PotTokenPair,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const cleanBase = lavalinkBaseUrl.replace(/\/+$/, "");
  const res = await fetchFn(`${cleanBase}/youtube`, {
    method: "POST",
    headers: {
      Authorization: lavalinkPassword,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      poToken: pair.poToken,
      visitorData: pair.visitorData,
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `Lavalink POST /youtube failed (${res.status})${text ? `: ${text.slice(0, 200)}` : ""}`,
    );
  }
}

export class PotTokenManager {
  private readonly deps: PotTokenManagerDeps;
  private readonly fetchFn: typeof fetch;
  private readonly nowFn: () => number;
  private readonly retryDelayMs: number;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<boolean> | null = null;
  private disposed = false;

  constructor(deps: PotTokenManagerDeps) {
    this.deps = deps;
    this.fetchFn = deps.fetchFn ?? fetch;
    this.nowFn = deps.nowFn ?? Date.now;
    this.retryDelayMs = Math.max(100, deps.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS);
  }

  start(): void {
    if (this.disposed) return;
    void this.refreshNow(false);
  }

  async refreshNow(bypassCache = true): Promise<boolean> {
    if (this.disposed) return false;
    if (this.inFlight) {
      return this.inFlight;
    }

    this.clearTimer();

    const run = (async (): Promise<boolean> => {
      try {
        const pair = await mintPotToken(this.deps.potProviderUrl, this.fetchFn, bypassCache);
        if (this.disposed) return false;

        await pushPotToLavalink(
          this.deps.lavalinkBaseUrl,
          this.deps.lavalinkPassword,
          pair,
          this.fetchFn,
        );
        if (this.disposed) return true;

        this.deps.logger.info("Refreshed YouTube poToken on Lavalink", {
          poTokenLength: pair.poToken.length,
          visitorDataLength: pair.visitorData.length,
          expiresAt: pair.expiresAtMs ? new Date(pair.expiresAtMs).toISOString() : null,
        });

        this.scheduleNext(this.computeNextDelayMs(pair.expiresAtMs));
        return true;
      } catch (error) {
        if (!this.disposed) {
          this.deps.logger.warn("Failed to refresh YouTube poToken", {
            error: error instanceof Error ? error.message : String(error),
            retryInMs: this.retryDelayMs,
          });
          this.scheduleNext(this.retryDelayMs);
        }
        return false;
      } finally {
        this.inFlight = null;
      }
    })();

    this.inFlight = run;
    return run;
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimer();
  }

  private computeNextDelayMs(expiresAtMs: number | null): number {
    if (expiresAtMs !== null) {
      const remaining = expiresAtMs - this.nowFn();
      if (remaining > 0) {
        return Math.min(
          this.deps.refreshIntervalMs,
          Math.max(MIN_REFRESH_DELAY_MS, remaining - EXPIRY_LEAD_TIME_MS),
        );
      }
    }
    return this.deps.refreshIntervalMs;
  }

  private scheduleNext(delayMs: number): void {
    if (this.disposed) return;
    this.clearTimer();
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.refreshNow(true);
    }, delayMs);
  }

  private clearTimer(): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
  }
}
