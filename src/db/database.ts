import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

interface Migration {
  version: number;
  name: string;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "init_history_and_playlists",
    sql: `
      CREATE TABLE IF NOT EXISTS play_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        encoded TEXT NOT NULL,
        identifier TEXT NOT NULL,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        uri TEXT NOT NULL,
        duration_ms INTEGER NOT NULL,
        artwork_url TEXT,
        is_stream INTEGER NOT NULL DEFAULT 0,
        is_seekable INTEGER NOT NULL DEFAULT 1,
        source_name TEXT NOT NULL DEFAULT 'youtube',
        requester_id TEXT NOT NULL,
        requester_tag TEXT NOT NULL,
        played_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_play_history_guild_id_desc
        ON play_history (guild_id, id DESC);

      CREATE INDEX IF NOT EXISTS idx_play_history_guild_requester_desc
        ON play_history (guild_id, requester_id, id DESC);

      CREATE TABLE IF NOT EXISTS playlists (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        name TEXT NOT NULL,
        is_shared INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(guild_id, owner_id, name)
      );

      CREATE TABLE IF NOT EXISTS playlist_tracks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        encoded TEXT NOT NULL,
        identifier TEXT NOT NULL,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        uri TEXT NOT NULL,
        duration_ms INTEGER NOT NULL,
        artwork_url TEXT,
        source_name TEXT NOT NULL DEFAULT 'youtube',
        added_by_id TEXT NOT NULL,
        added_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_playlist_tracks_playlist_pos
        ON playlist_tracks (playlist_id, position ASC);
    `,
  },
];

export class MuzakDatabase {
  readonly db: DatabaseSync;

  constructor(databasePath: string) {
    if (databasePath !== ":memory:") {
      mkdirSync(dirname(databasePath), { recursive: true });
    }
    this.db = new DatabaseSync(databasePath);
    this.configure();
    this.migrate();
  }

  private configure(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA temp_store = MEMORY;
    `);
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      );
    `);

    const appliedRows = this.db
      .prepare("SELECT version FROM schema_migrations")
      .all() as Array<{ version: number }>;
    const applied = new Set(appliedRows.map((row) => Number(row.version)));

    const insertMigration = this.db.prepare(
      "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
    );

    for (const migration of MIGRATIONS) {
      if (applied.has(migration.version)) continue;
      this.db.exec("BEGIN");
      try {
        this.db.exec(migration.sql);
        insertMigration.run(migration.version, migration.name, Date.now());
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
    }
  }

  close(): void {
    this.db.close();
  }
}
