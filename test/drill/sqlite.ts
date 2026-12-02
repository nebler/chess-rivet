import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { RawAccess } from "rivetkit/db";

export function open(file: string): RawAccess {
  const db = new DatabaseSync(file);
  let queued = Promise.resolve();
  const sql: RawAccess = {
    execute: async <Row extends Record<string, unknown>>(query: string, ...parameters: unknown[]) => {
      const statement = db.prepare(query);
      return statement.all(...parameters as SQLInputValue[]) as Row[];
    },
    transaction: (callback) => {
      const next = queued.then(async () => {
        db.exec("BEGIN IMMEDIATE");
        try {
          const value = await callback(sql);
          db.exec("COMMIT");
          return value;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      });
      queued = next.then(() => undefined, () => undefined);
      return next;
    },
    close: async () => db.close(),
  };
  return sql;
}
