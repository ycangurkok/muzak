import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPlayAutocompleteChoices,
  formatHistoryChoice,
  formatYouTubeSuggestionChoice,
  isUrlLikeQuery,
  MAX_DISCORD_CHOICE_LENGTH,
  truncateDisplay,
  truncateValue,
  YouTubeSuggestClient,
} from "../src/music/autocomplete.js";
import type { MusicTrack } from "../src/types/music.js";

function makeTrack(overrides: Partial<MusicTrack> = {}): MusicTrack {
  return {
    encoded: "enc",
    identifier: "vid1",
    title: "Daft Punk - Instant Crush",
    author: "Daft Punk",
    uri: "https://www.youtube.com/watch?v=vid1&pp=tracking",
    durationMs: 220_000,
    artworkUrl: null,
    isStream: false,
    isSeekable: true,
    sourceName: "youtube",
    requester: { id: "u1", tag: "Alice#0001" },
    ...overrides,
  };
}

test("autocomplete formatting helpers enforce 100-char Discord limits and clean values", () => {
  assert.equal(isUrlLikeQuery("https://youtu.be/abc"), true);
  assert.equal(isUrlLikeQuery("http://open.spotify.com/track/123"), true);
  assert.equal(isUrlLikeQuery("spotify:track:123"), true);
  assert.equal(isUrlLikeQuery("daft punk instant crush"), false);

  const longTitle = "A".repeat(120);
  const display = truncateDisplay(longTitle);
  const value = truncateValue(longTitle);
  assert.equal(display.length, MAX_DISCORD_CHOICE_LENGTH);
  assert.equal(display.endsWith("…"), true);
  assert.equal(value.length, MAX_DISCORD_CHOICE_LENGTH);
  assert.equal(value.endsWith("…"), false);

  // Author already inside title is not duplicated; tracking params stripped from normalized URI
  const choice1 = formatHistoryChoice(makeTrack());
  assert.deepEqual(choice1, {
    name: "🕘 Daft Punk - Instant Crush",
    value: "https://www.youtube.com/watch?v=vid1",
  });

  // Separate author is appended; unknown author is omitted
  const choice2 = formatHistoryChoice(makeTrack({ title: "Teardrop", author: "Massive Attack" }));
  assert.equal(choice2?.name, "🕘 Teardrop — Massive Attack");

  const choiceUnknown = formatHistoryChoice(makeTrack({ title: "Mystery", author: "Unknown Artist" }));
  assert.equal(choiceUnknown?.name, "🕘 Mystery");

  // Long URI (> 100 chars) falls back cleanly to title
  const longUriTrack = makeTrack({
    title: "Long URI Song",
    uri: `https://example.com/${"x".repeat(110)}`,
  });
  assert.equal(formatHistoryChoice(longUriTrack)?.value, "Long URI Song");

  const ytChoice = formatYouTubeSuggestionChoice(`daft punk ${"x".repeat(120)}`);
  assert.ok(ytChoice);
  assert.equal(ytChoice.name.startsWith("🔍 "), true);
  assert.ok(ytChoice.name.length <= MAX_DISCORD_CHOICE_LENGTH);
  assert.ok(ytChoice.value.length <= MAX_DISCORD_CHOICE_LENGTH);
  assert.equal(ytChoice.value.includes("…"), false);
});

test("buildPlayAutocompleteChoices merges history and YouTube suggestions with caps and deduplication", () => {
  const historyTracks = Array.from({ length: 8 }, (_, idx) =>
    makeTrack({
      identifier: `h-${idx + 1}`,
      title: `History Song ${idx + 1}`,
      author: "Artist",
      uri: `https://www.youtube.com/watch?v=h${idx + 1}`,
    }),
  );

  // Empty query allows up to limit (10) history items
  const emptyChoices = buildPlayAutocompleteChoices({
    query: "",
    historyTracks,
    youtubeSuggestions: ["should be ignored if not passed"],
    limit: 10,
  });
  assert.equal(emptyChoices.length, 8);
  assert.ok(emptyChoices.every((c) => c.name.startsWith("🕘 ")));

  // Typed query pins exact user input at index 0, caps history at 5, and fills remaining slots with YouTube suggestions
  const typedChoices = buildPlayAutocompleteChoices({
    query: "deftones passenger",
    historyTracks,
    youtubeSuggestions: [
      "deftones passenger", // echoes typed query, must be deduplicated
      "history song 1", // duplicates history title, must be skipped
      "history song 2", // duplicates history title, must be skipped
      "deftones passenger live",
      "deftones passenger acoustic",
      "deftones passenger lyrics",
      "deftones passenger slowed",
    ],
    limit: 10,
  });

  assert.equal(typedChoices.length, 10);
  assert.deepEqual(typedChoices[0], {
    name: "🔍 deftones passenger",
    value: "deftones passenger",
  });
  assert.equal(typedChoices.slice(1, 6).every((c) => c.name.startsWith("🕘 ")), true);
  assert.equal(typedChoices.slice(6).every((c) => c.name.startsWith("🔍 ")), true);
  assert.equal(
    typedChoices.filter((c) => c.value === "deftones passenger").length,
    1,
  );
  assert.equal(
    typedChoices.some((c) => c.value === "history song 1"),
    false,
  );

  // URL-like query does not prepend a 🔍 choice
  const urlChoices = buildPlayAutocompleteChoices({
    query: "https://youtu.be/h1",
    historyTracks: [historyTracks[0]!],
    youtubeSuggestions: [],
    limit: 10,
  });
  assert.deepEqual(urlChoices, [
    {
      name: "🕘 History Song 1 — Artist",
      value: "https://www.youtube.com/watch?v=h1",
    },
  ]);
});

test("YouTubeSuggestClient fetches, caches, deduplicates in-flight, and handles failures safely", async () => {
  let fetchCount = 0;
  let fakeNow = 1_000;
  const requestedUrls: string[] = [];

  const client = new YouTubeSuggestClient({
    now: () => fakeNow,
    cacheTtlMs: 30_000,
    fetchImpl: async (input) => {
      fetchCount++;
      requestedUrls.push(String(input));
      return new Response(
        JSON.stringify([
          "daft punk",
          ["daft punk instant crush", "Daft Punk Instant Crush", "daft punk one more time", ""],
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  // Short (< 2) or URL-like queries never hit the network
  assert.deepEqual(await client.suggest("a"), []);
  assert.deepEqual(await client.suggest("https://youtu.be/abc"), []);
  assert.deepEqual(await client.suggest("spotify:track:123"), []);
  assert.equal(fetchCount, 0);

  // Concurrent requests share one in-flight fetch and case-fold deduplicate results
  const [r1, r2] = await Promise.all([
    client.suggest("  daft   punk "),
    client.suggest("DAFT PUNK"),
  ]);
  assert.equal(fetchCount, 1);
  assert.equal(
    requestedUrls[0],
    "https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=daft%20punk",
  );
  assert.deepEqual(r1, ["daft punk instant crush", "daft punk one more time"]);
  assert.deepEqual(r2, r1);

  // Cache hit within TTL does not refetch
  fakeNow += 10_000;
  const r3 = await client.suggest("daft punk");
  assert.equal(fetchCount, 1);
  assert.deepEqual(r3, r1);

  // After TTL expires, refetches
  fakeNow += 25_000;
  await client.suggest("daft punk");
  assert.equal(fetchCount, 2);

  // Transient HTTP/network/malformed errors return [] cleanly without throwing or caching
  let errorMode: "http" | "throw" | "badjson" = "http";
  let failingFetches = 0;
  const unreliableClient = new YouTubeSuggestClient({
    fetchImpl: async () => {
      failingFetches++;
      if (errorMode === "http") {
        return new Response("rate limited", { status: 429 });
      }
      if (errorMode === "throw") {
        throw new Error("network timeout");
      }
      return new Response("{not-json", { status: 200 });
    },
  });

  assert.deepEqual(await unreliableClient.suggest("metallica"), []);
  errorMode = "throw";
  assert.deepEqual(await unreliableClient.suggest("metallica"), []);
  errorMode = "badjson";
  assert.deepEqual(await unreliableClient.suggest("metallica"), []);
  assert.equal(failingFetches, 3);
});
