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
}
