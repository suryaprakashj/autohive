import fs from 'node:fs';
import path from 'node:path';
import initSqlJs, { Database, SqlJsStatic } from 'sql.js';
import type { Bee, Cell, Config, HiveEvent, Project, Run } from '../shared/types';
import { DEFAULT_CONFIG, normalizeProject } from '../shared/types';
import { localDate } from './util';

let SQL: SqlJsStatic | null = null;

/** sql.js is SQLite compiled to WebAssembly: no native build, no installer, no admin rights. */
export async function loadSql(): Promise<SqlJsStatic> {
  if (!SQL) {
    const wasmPath = require.resolve('sql.js/dist/sql-wasm.wasm');
    const wasmBinary = fs.readFileSync(wasmPath);
    SQL = await initSqlJs({ wasmBinary: wasmBinary.buffer.slice(wasmBinary.byteOffset, wasmBinary.byteOffset + wasmBinary.byteLength) as ArrayBuffer });
  }
  return SQL;
}

export const DB_FILE = 'autohive.db';
const SCHEMA_VERSION = 1;

/** Check that a database file opens and passes SQLite's own integrity check. */
export async function checkDatabaseFile(file: string): Promise<boolean> {
  const sql = await loadSql();
  try {
    const db = new sql.Database(fs.readFileSync(file));
    const res = db.exec('PRAGMA integrity_check');
    db.close();
    return res[0]?.values[0]?.[0] === 'ok';
  } catch {
    return false;
  }
}

/**
 * The hive's memory. Projects, bees and cells are stored as JSON rows so the schema can
 * grow without migrations for every new field. Writes are saved to disk shortly after they
 * happen, through a temporary file and a rename, so a crash never leaves a half-written file.
 */
export class Store {
  private saveTimer: NodeJS.Timeout | null = null;
  private closed = false;

  private constructor(private db: Database, readonly dir: string) {}

  static async open(dir: string): Promise<Store> {
    const sql = await loadSql();
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, DB_FILE);
    const db = fs.existsSync(file) ? new sql.Database(fs.readFileSync(file)) : new sql.Database();
    const store = new Store(db, dir);
    store.migrate();
    store.saveNow();
    store.dailyBackup();
    return store;
  }

  get file(): string {
    return path.join(this.dir, DB_FILE);
  }

  private migrate(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS bees (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS cells (id TEXT PRIMARY KEY, status TEXT NOT NULL, work_item INTEGER, project_id TEXT, updated_at TEXT, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS cells_status ON cells(status);
      CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, cell_id TEXT NOT NULL, started_at TEXT, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS runs_cell ON runs(cell_id);
      CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, cell_id TEXT, at TEXT NOT NULL, text TEXT NOT NULL);
    `);
    const v = this.getKv<number>('schema', 0);
    if (v < SCHEMA_VERSION) this.setKv('schema', SCHEMA_VERSION);
  }

  // ---- low level ----
  private all<T>(sql: string, params: (string | number | null)[] = []): T[] {
    const st = this.db.prepare(sql);
    st.bind(params);
    const rows: T[] = [];
    while (st.step()) rows.push(st.getAsObject() as T);
    st.free();
    return rows;
  }
  private exec(sql: string, params: (string | number | null)[] = []): void {
    if (this.closed) throw new Error('The database is closed (the data folder is being moved).');
    this.db.run(sql, params);
    this.scheduleSave();
  }

  getKv<T>(key: string, fallback: T): T {
    const row = this.all<{ value: string }>('SELECT value FROM kv WHERE key = ?', [key])[0];
    return row ? (JSON.parse(row.value) as T) : fallback;
  }
  setKv(key: string, value: unknown): void {
    this.exec('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, JSON.stringify(value)]);
  }

  // ---- config ----
  getConfig(): Config {
    const c = this.getKv<Partial<Config>>('config', {});
    return { ...DEFAULT_CONFIG, ...c, gates: { ...DEFAULT_CONFIG.gates, ...(c.gates ?? {}) } };
  }
  setConfig(c: Config): void {
    this.setKv('config', c);
  }

  // ---- projects and bees ----
  projects(): Project[] {
    return this.all<{ data: string }>('SELECT data FROM projects').map((r) => normalizeProject(JSON.parse(r.data)));
  }
  saveProject(p: Project): void {
    this.exec('INSERT INTO projects(id, data) VALUES(?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data', [p.id, JSON.stringify(p)]);
  }
  deleteProject(id: string): void {
    this.exec('DELETE FROM projects WHERE id = ?', [id]);
  }
  bees(): Bee[] {
    return this.all<{ data: string }>('SELECT data FROM bees').map((r) => JSON.parse(r.data) as Bee).sort((a, b) => a.order - b.order);
  }
  saveBee(b: Bee): void {
    this.exec('INSERT INTO bees(id, data) VALUES(?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data', [b.id, JSON.stringify(b)]);
  }
  deleteBee(id: string): void {
    this.exec('DELETE FROM bees WHERE id = ?', [id]);
  }

  // ---- cells ----
  cells(statuses?: string[]): Cell[] {
    const rows = statuses
      ? this.all<{ data: string }>(`SELECT data FROM cells WHERE status IN (${statuses.map(() => '?').join(',')})`, statuses)
      : this.all<{ data: string }>('SELECT data FROM cells');
    return rows.map((r) => JSON.parse(r.data) as Cell).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  cell(id: string): Cell | null {
    const r = this.all<{ data: string }>('SELECT data FROM cells WHERE id = ?', [id])[0];
    return r ? (JSON.parse(r.data) as Cell) : null;
  }
  hasWorkItem(projectId: string, workItemId: number): boolean {
    return this.all('SELECT 1 FROM cells WHERE project_id = ? AND work_item = ?', [projectId, workItemId]).length > 0;
  }
  saveCell(c: Cell): void {
    this.exec(
      `INSERT INTO cells(id, status, work_item, project_id, updated_at, data) VALUES(?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at, data = excluded.data`,
      [c.id, c.status, c.workItemId, c.projectId, c.updatedAt, JSON.stringify(c)]
    );
  }

  /** Remove a task and everything recorded about it. */
  deleteCell(id: string): void {
    this.exec('DELETE FROM cells WHERE id = ?', [id]);
    this.exec('DELETE FROM runs WHERE cell_id = ?', [id]);
    this.exec('DELETE FROM events WHERE cell_id = ?', [id]);
  }

  /** Make the database file as small as its contents. */
  compact(): void {
    this.db.run('VACUUM');
    this.saveNow();
  }

  // ---- runs and events ----
  runs(cellId?: string): Run[] {
    const rows = cellId
      ? this.all<{ data: string }>('SELECT data FROM runs WHERE cell_id = ? ORDER BY started_at', [cellId])
      : this.all<{ data: string }>('SELECT data FROM runs ORDER BY started_at');
    return rows.map((r) => JSON.parse(r.data) as Run);
  }
  saveRun(r: Run): void {
    this.exec('INSERT INTO runs(id, cell_id, started_at, data) VALUES(?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data', [
      r.id,
      r.cellId,
      r.startedAt,
      JSON.stringify(r)
    ]);
  }
  addEvent(cellId: string | null, text: string): void {
    this.exec('INSERT INTO events(cell_id, at, text) VALUES(?, ?, ?)', [cellId, new Date().toISOString(), text]);
  }
  events(limit = 200): HiveEvent[] {
    return this.all<{ id: number; cell_id: string | null; at: string; text: string }>('SELECT * FROM events ORDER BY id DESC LIMIT ?', [limit]).map((e) => ({
      id: e.id,
      cellId: e.cell_id,
      at: e.at,
      text: e.text
    }));
  }

  // ---- saving ----
  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 400);
  }

  saveNow(): void {
    if (this.closed) return;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const data = this.db.export();
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, this.file);
  }

  private dailyBackup(): void {
    const dir = path.join(this.dir, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const today = path.join(dir, `autohive-${localDate()}.db`);
    if (!fs.existsSync(today)) fs.copyFileSync(this.file, today);
    const all = fs.readdirSync(dir).filter((f) => /^autohive-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    for (const old of all.slice(0, Math.max(0, all.length - 7))) fs.rmSync(path.join(dir, old), { force: true });
  }

  close(): void {
    if (this.closed) return;
    this.saveNow();
    this.closed = true;
    this.db.close();
  }
}
