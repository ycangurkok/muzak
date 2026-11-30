import type { DatabaseSync } from "node:sqlite";
import type { MusicTrack } from "../types/music.js";

export interface HistoryRecord {
  id: number;
  guildId: string;
  track: MusicTrack;
  playedAt: number;
}

interface RawHistoryRow {
  id: number;
  guild_id: string;
  encoded: string;
  identifier: string;
  title: string;
  author: string;
  uri: string;
  duration_ms: number;
  artwork_url: string | null;
  is_stream: number;
  is_seekable: number;
  source_name: string;
  requester_id: string;
  requester_tag: string;
  played_at: number;
}

const HISTORY_SCAN_LIMIT = 500;

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function escapeSqlLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function rowToRecord(row: RawHistoryRow): HistoryRecord {
  return {
    id: Number(row.id),
    guildId: String(row.guild_id),
    playedAt: Number(row.played_at),
    track: {
      encoded: String(row.encoded),
      identifier: String(row.identifier),
      title: String(row.title),
      author: String(row.author),
      uri: String(row.uri),
      durationMs: Number(row.duration_ms),
      artworkUrl: row.artwork_url ? String(row.artwork_url) : null,
      isStream: Boolean(row.is_stream),
      isSeekable: Boolean(row.is_seekable),
      sourceName: String(row.source_name),
      requester: {
        id: String(row.requester_id),
        tag: String(row.requester_tag),
      },
    },
  };
}

export class HistoryRepository {
  private readonly insertStmt;
  private readonly recentStmt;
  private readonly beforeIdStmt;
  private readonly byRequesterStmt;
  private readonly byIdStmt;
  private readonly recentDistinctStmt;
  private readonly searchDistinctLikeStmt;

  constructor(private readonly db: DatabaseSync) {
    this.insertStmt = this.db.prepare(`
      INSERT INTO play_history (
        guild_id, encoded, identifier, title, author, uri, duration_ms,
        artwork_url, is_stream, is_seekable, source_name,
        requester_id, requester_tag, played_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.recentStmt = this.db.prepare(`
      SELECT * FROM play_history
      WHERE guild_id = ?
      ORDER BY id DESC
      LIMIT ?
    `);

    this.beforeIdStmt = this.db.prepare(`
      SELECT * FROM play_history
      WHERE guild_id = ? AND id < ?
      ORDER BY id DESC
      LIMIT ?
    `);

    this.byRequesterStmt = this.db.prepare(`
      SELECT * FROM play_history
      WHERE guild_id = ? AND requester_id = ?
      ORDER BY id DESC
      LIMIT ?
    `);

    this.byIdStmt = this.db.prepare(`
      SELECT * FROM play_history
      WHERE guild_id = ? AND id = ?
      LIMIT 1
    `);

    this.recentDistinctStmt = this.db.prepare(`
      SELECT h.*
      FROM play_history h
      INNER JOIN (
        SELECT MAX(id) AS max_id
        FROM play_history
        WHERE guild_id = ?
        GROUP BY identifier
      ) latest ON h.id = latest.max_id
      ORDER BY h.id DESC
      LIMIT ?
    `);

    this.searchDistinctLikeStmt = this.db.prepare(`
      SELECT h.*
      FROM play_history h
      INNER JOIN (
        SELECT MAX(id) AS max_id
        FROM play_history
        WHERE guild_id = ?
          AND (title LIKE ? ESCAPE '\\' OR author LIKE ? ESCAPE '\\' OR uri LIKE ? ESCAPE '\\' OR identifier LIKE ? ESCAPE '\\')
        GROUP BY identifier
      ) latest ON h.id = latest.max_id
      ORDER BY h.id DESC
      LIMIT ?
    `);
  }

  recordPlay(guildId: string, track: MusicTrack, playedAt = Date.now()): number {
    const result = this.insertStmt.run(
      guildId,
      track.encoded,
      track.identifier,
      track.title,
      track.author,
      track.uri,
      track.durationMs,
      track.artworkUrl,
      track.isStream ? 1 : 0,
      track.isSeekable ? 1 : 0,
      track.sourceName,
      track.requester.id,
      track.requester.tag,
      playedAt,
    );
    return Number(result.lastInsertRowid);
  }

  getRecent(guildId: string, limit = 20): HistoryRecord[] {
    const rows = this.recentStmt.all(guildId, limit) as unknown as RawHistoryRow[];
    return rows.map(rowToRecord);
  }

  getOlderThan(guildId: string, beforeId: number, limit = 10): HistoryRecord[] {
    const rows = this.beforeIdStmt.all(guildId, beforeId, limit) as unknown as RawHistoryRow[];
    return rows.map(rowToRecord);
  }

  getByRequester(guildId: string, requesterId: string, limit = 20): HistoryRecord[] {
    const rows = this.byRequesterStmt.all(guildId, requesterId, limit) as unknown as RawHistoryRow[];
    return rows.map(rowToRecord);
  }

  getById(guildId: string, id: number): HistoryRecord | null {
    const row = this.byIdStmt.get(guildId, id) as unknown as RawHistoryRow | undefined;
    return row ? rowToRecord(row) : null;
  }

  /**
   * Returns up to `limit` distinct tracks (deduplicated by track identifier, keeping the latest play)
   * matching `query` for autocomplete suggestions, ranked by match strength then recency.
   */
  searchRecentDistinct(guildId: string, query: string, limit = 10): HistoryRecord[] {
    const safeLimit = Math.max(1, Math.min(25, Math.floor(limit)));
    const normalized = normalizeWhitespace(query);

    if (!normalized) {
      const rows = this.recentDistinctStmt.all(guildId, safeLimit) as unknown as RawHistoryRow[];
      return rows.map(rowToRecord);
    }

    const normalizedLower = normalized.toLowerCase();
    const tokens = normalizedLower.split(" ").filter(Boolean).slice(0, 6);
    if (tokens.length === 0) {
      const rows = this.recentDistinctStmt.all(guildId, safeLimit) as unknown as RawHistoryRow[];
      return rows.map(rowToRecord);
    }

    const scannedRows = this.recentDistinctStmt.all(
      guildId,
      HISTORY_SCAN_LIMIT,
    ) as unknown as RawHistoryRow[];
    const scannedRecords = scannedRows.map(rowToRecord);

    const scoreRecord = (record: HistoryRecord): number | null => {
      const titleLower = record.track.title.toLowerCase();
      const authorLower = record.track.author.toLowerCase();
      const uriLower = record.track.uri.toLowerCase();
      const identifierLower = record.track.identifier.toLowerCase();

      const allTokensInTitleOrAuthor = tokens.every(
        (token) => titleLower.includes(token) || authorLower.includes(token),
      );
      const matchesUriOrId =
        uriLower.includes(normalizedLower) || identifierLower.includes(normalizedLower);

      if (!allTokensInTitleOrAuthor && !matchesUriOrId) {
        return null;
      }

      if (titleLower.startsWith(normalizedLower) || authorLower.startsWith(normalizedLower)) {
        return 0;
      }
      if (titleLower.includes(normalizedLower) || authorLower.includes(normalizedLower)) {
        return 1;
      }
      return 2;
    };

    const matchedById = new Map<number, { record: HistoryRecord; rank: number }>();
    for (const record of scannedRecords) {
      const rank = scoreRecord(record);
      if (rank !== null) {
        matchedById.set(record.id, { record, rank });
      }
    }

    // If a guild has more than HISTORY_SCAN_LIMIT distinct tracks and we still need matches,
    // query SQLite directly with the first token so older favorites remain discoverable.
    if (matchedById.size < safeLimit && scannedRecords.length >= HISTORY_SCAN_LIMIT) {
      const firstToken = tokens[0]!;
      const likePattern = `%${escapeSqlLike(firstToken)}%`;
      const fallbackRows = this.searchDistinctLikeStmt.all(
        guildId,
        likePattern,
        likePattern,
        likePattern,
        likePattern,
        HISTORY_SCAN_LIMIT,
      ) as unknown as RawHistoryRow[];

      for (const row of fallbackRows) {
        const record = rowToRecord(row);
        if (matchedById.has(record.id)) continue;
        const rank = scoreRecord(record);
        if (rank !== null) {
          matchedById.set(record.id, { record, rank });
        }
      }
    }

    return [...matchedById.values()]
      .sort((a, b) => a.rank - b.rank || b.record.id - a.record.id)
      .slice(0, safeLimit)
      .map((entry) => entry.record);
  }
}
