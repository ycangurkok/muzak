import test from "node:test";
import assert from "node:assert/strict";
import {
  PotTokenManager,
  mintPotToken,
  pushPotToLavalink,
} from "../src/music/potTokenManager.js";
import type { Logger } from "../src/utils/logger.js";

function createTestLogger(): {
  logger: Logger;
  infos: Array<{ message: string; meta?: Record<string, unknown> }>;
  warns: Array<{ message: string; meta?: Record<string, unknown> }>;
} {
  const infos: Array<{ message: string; meta?: Record<string, unknown> }> = [];
  const warns: Array<{ message: string; meta?: Record<string, unknown> }> = [];
  return {
    infos,
    warns,
    logger: {
      debug: () => {},
      info: (message, meta) => infos.push({ message, meta }),
      warn: (message, meta) => warns.push({ message, meta }),
      error: () => {},
    },
  };
}

test("mintPotToken uses direct /get_pot response when poToken and contentBinding are returned", async () => {
  const calls: Array<{ url: string; body: string }> = [];
  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = String(init?.body ?? "");
    calls.push({ url, body });
    return new Response(
      JSON.stringify({
        poToken: "pot-abc123",
        contentBinding: "visitor-xyz",
        expiresAt: "2026-11-30T12:00:00.000Z",
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  const pair = await mintPotToken("http://pot-provider:4416/", mockFetch, false);
  assert.equal(pair.poToken, "pot-abc123");
  assert.equal(pair.visitorData, "visitor-xyz");
  assert.equal(pair.expiresAtMs, Date.parse("2026-11-30T12:00:00.000Z"));
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, "http://pot-provider:4416/get_pot");
  assert.deepEqual(JSON.parse(calls[0]!.body), { bypass_cache: false });
});

test("mintPotToken falls back to YouTube visitor_id when contentBinding is omitted", async () => {
  const calls: Array<{ url: string; body: unknown }> = [];
  let potAttempt = 0;

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, body });

    if (url.endsWith("/get_pot")) {
      potAttempt += 1;
      if (potAttempt === 1) {
        return new Response(JSON.stringify({ error: "missing content_binding" }), { status: 400 });
      }
      return new Response(
        JSON.stringify({
          poToken: "pot-bound-999",
          contentBinding: "yt-visitor-bound",
          expiresAt: "2026-11-30T14:00:00.000Z",
        }),
        { status: 200 },
      );
    }

    assert.equal(url, "https://www.youtube.com/youtubei/v1/visitor_id?prettyPrint=false");
    return new Response(
      JSON.stringify({
        responseContext: { visitorData: "yt-visitor-bound" },
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  const pair = await mintPotToken("http://pot-provider:4416", mockFetch, false);
  assert.equal(pair.poToken, "pot-bound-999");
  assert.equal(pair.visitorData, "yt-visitor-bound");
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2]?.body, { content_binding: "yt-visitor-bound", bypass_cache: true });
});

test("pushPotToLavalink posts poToken and visitorData with Authorization header and throws on failure", async () => {
  const sent: Array<{ url: string; auth: string | null; body: unknown }> = [];
  let statusToReturn = 204;

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    sent.push({
      url: String(input),
      auth: headers.get("Authorization"),
      body: JSON.parse(String(init?.body ?? "{}")),
    });
    return new Response(statusToReturn >= 400 ? "Unauthorized" : null, { status: statusToReturn });
  }) as typeof fetch;

  await pushPotToLavalink(
    "http://lavalink:2333/",
    "secret-pass",
    { poToken: "pot-1", visitorData: "vis-1", expiresAtMs: null },
    mockFetch,
  );
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.url, "http://lavalink:2333/youtube");
  assert.equal(sent[0]?.auth, "secret-pass");
  assert.deepEqual(sent[0]?.body, { poToken: "pot-1", visitorData: "vis-1" });

  statusToReturn = 401;
  await assert.rejects(
    () =>
      pushPotToLavalink(
        "http://lavalink:2333",
        "wrong-pass",
        { poToken: "pot-1", visitorData: "vis-1", expiresAtMs: null },
        mockFetch,
      ),
    /401/,
  );
});

test("PotTokenManager pushes tokens, handles errors gracefully, and disposes timers cleanly", async () => {
  const { logger, infos, warns } = createTestLogger();
  let failProvider = false;
  let pushedCount = 0;

  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/get_pot")) {
      if (failProvider) {
        return new Response("down", { status: 503 });
      }
      return new Response(
        JSON.stringify({
          poToken: "pot-live-token",
          contentBinding: "vis-live",
          expiresAt: "2026-11-30T01:00:00.000Z",
        }),
        { status: 200 },
      );
    }
    if (url.endsWith("/youtube")) {
      pushedCount += 1;
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  }) as typeof fetch;

  const manager = new PotTokenManager({
    potProviderUrl: "http://pot-provider:4416",
    lavalinkBaseUrl: "http://lavalink:2333",
    lavalinkPassword: "pass",
    refreshIntervalMs: 1_800_000,
    retryDelayMs: 500,
    logger,
    fetchFn: mockFetch,
    nowFn: () => Date.parse("2026-11-30T00:00:00.000Z"),
  });

  try {
    const ok = await manager.refreshNow(false);
    assert.equal(ok, true);
    assert.equal(pushedCount, 1);
    assert.equal(infos.length, 1);
    assert.equal(infos[0]?.meta?.poTokenLength, "pot-live-token".length);

    failProvider = true;
    const failed = await manager.refreshNow(true);
    assert.equal(failed, false);
    assert.equal(warns.length, 1);
  } finally {
    manager.dispose();
  }
});
