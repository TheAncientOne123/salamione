// Base de datos SQLite (node:sqlite, sin dependencias nativas).
// users: cuentas · sessions: sesiones de login · workspaces: una evaluación por organización (estado en JSON).
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let db = null;

export function openDb(file = process.env.DB_FILE || path.resolve('data/salamione.db')) {
  if (db) return db;
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      ai_config TEXT,
      onboarded INTEGER NOT NULL DEFAULT 0,
      active_workspace TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workspaces (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      ig INTEGER NOT NULL DEFAULT 1,
      state TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ws_user ON workspaces(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  `);
  migrate(db);
  return db;
}

export const getDb = () => db || openDb();

/** Migraciones simples: agrega columnas nuevas a bases creadas con versiones anteriores. */
function migrate(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
  // Cuentas de prueba temporales (se borran solas). "demo_expires_at" evita chocar con sessions.expires_at.
  if (!cols.has('is_demo')) db.exec('ALTER TABLE users ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0');
  if (!cols.has('demo_expires_at')) db.exec('ALTER TABLE users ADD COLUMN demo_expires_at TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_demo ON users(is_demo, demo_expires_at)');
}
