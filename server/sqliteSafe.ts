import { DatabaseSync } from 'node:sqlite';
import { MAX_ETA_SECONDS } from '../src/shared/utils';

type DbStatement = ReturnType<DatabaseSync['prepare']>;

export function coerceSqliteNumber(val: unknown): number {
  if (typeof val === 'bigint') {
    if (val > BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER;
    if (val < BigInt(Number.MIN_SAFE_INTEGER)) return Number.MIN_SAFE_INTEGER;
    return Number(val);
  }
  const n = Number(val);
  return Number.isFinite(n) ? n : 0;
}

export function sanitizeDbNonNegInt(val: unknown, fallback = 0): number {
  if (val === null || val === undefined) return fallback;
  const n = typeof val === 'bigint' ? coerceSqliteNumber(val) : Number(val);
  if (!Number.isFinite(n)) return fallback;
  const rounded = Math.round(n);
  if (rounded < 0) return 0;
  if (rounded > Number.MAX_SAFE_INTEGER) return Number.MAX_SAFE_INTEGER;
  return rounded;
}

export function sanitizeDbEta(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  const n = typeof val === 'bigint' ? coerceSqliteNumber(val) : Number(val);
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n);
  if (rounded < 0 || rounded > MAX_ETA_SECONDS) return null;
  return rounded;
}

function normalizeSqliteRow<T>(row: T): T {
  if (!row || typeof row !== 'object') return row;
  const obj = row as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    if (typeof val === 'bigint') {
      obj[key] = coerceSqliteNumber(val);
    }
  }
  return row;
}

function wrapSqliteStatement(stmt: DbStatement): DbStatement {
  const origGet = stmt.get.bind(stmt);
  const origAll = stmt.all.bind(stmt);
  const origRun = stmt.run.bind(stmt);
  const origIterate = stmt.iterate.bind(stmt);
  return {
    get: (...args: Parameters<DbStatement['get']>) => normalizeSqliteRow(origGet(...args)),
    all: (...args: Parameters<DbStatement['all']>) => {
      const rows = origAll(...args);
      for (let i = 0; i < rows.length; i++) {
        normalizeSqliteRow(rows[i]);
      }
      return rows;
    },
    run: (...args: Parameters<DbStatement['run']>) => {
      const res = origRun(...args);
      return {
        changes: typeof res.changes === 'bigint' ? coerceSqliteNumber(res.changes) : res.changes,
        lastInsertRowid:
          typeof res.lastInsertRowid === 'bigint' ? coerceSqliteNumber(res.lastInsertRowid) : res.lastInsertRowid,
      };
    },
    iterate: (...args: Parameters<DbStatement['iterate']>) => {
      const iter = origIterate(...args);
      return (function* () {
        for (const row of iter) {
          yield normalizeSqliteRow(row);
        }
      })();
    },
  } as unknown as DbStatement;
}

export function openSafeSqliteDatabase(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(dbPath, { readBigInts: true });
  const rawPrepare = db.prepare.bind(db);
  db.prepare = ((sql: string) => wrapSqliteStatement(rawPrepare(sql))) as typeof db.prepare;
  return db;
}
