import { Database, SQLiteError } from "bun:sqlite";

export type FileLock = Disposable;

const WAIT_MS = 50;

// Bun has no file lock of its own. A SQLite transaction holds one on its database file, here an
// empty one, and the system releases it when the process ends, even after `kill -9`.
const lock = (path: string, begin: "BEGIN" | "BEGIN EXCLUSIVE"): FileLock | null => {
  const db = new Database(path);
  try {
    db.run(begin);
    // A plain transaction takes its shared lock at the first read.
    db.query("SELECT 1 FROM sqlite_schema").all();
    return db;
  } catch (e) {
    db.close();
    if (e instanceof SQLiteError && e.code?.startsWith("SQLITE_BUSY")) return null;
    throw e;
  }
};

// null when any run holds the lock.
export const tryExclusiveLock = (path: string): FileLock | null => lock(path, "BEGIN EXCLUSIVE");

// Waits while a run holds the lock exclusively.
export const sharedLock = async (path: string): Promise<FileLock> => {
  for (;;) {
    const held = lock(path, "BEGIN");
    if (held) return held;
    await Bun.sleep(WAIT_MS);
  }
};
