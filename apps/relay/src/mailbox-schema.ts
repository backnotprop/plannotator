/**
 * A mailbox's tables (src/mailbox.ts), made with the mailbox. A mailbox made
 * before R2 (R1's schema: no `next_n`, no items, no commands), before R3 (no
 * `fcm_token`), before 1.1 or before account ties (and `removed_devices`) gains what it lacks on its
 * first request. Only added tables and columns, so earlier code reads and
 * writes them as before (a rollback keeps working).
 */
import type { SqlLike } from "./accounts/ledger";
import { tieSchema } from "./accounts/ties";

const columnsOf = (sql: SqlLike, table: string): unknown[] => sql.exec(`PRAGMA table_info(${table})`).toArray().map((c) => c.name);

export function mailboxSchema(sql: SqlLike): void {
  sql.exec("CREATE TABLE IF NOT EXISTS mailbox (secret_sha256 TEXT NOT NULL)");
  sql.exec(
    "CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, secret_sha256 TEXT NOT NULL, carriage INTEGER NOT NULL, cursor INTEGER NOT NULL, apns_token TEXT, apns_environment TEXT, next_n INTEGER NOT NULL DEFAULT 1)",
  );
  const columns = columnsOf(sql, "devices");
  if (!columns.includes("next_n")) sql.exec("ALTER TABLE devices ADD COLUMN next_n INTEGER NOT NULL DEFAULT 1");
  if (!columns.includes("fcm_token")) sql.exec("ALTER TABLE devices ADD COLUMN fcm_token TEXT");
  if (!columns.includes("agent")) sql.exec("ALTER TABLE devices ADD COLUMN agent INTEGER NOT NULL DEFAULT 0");
  if (!columns.includes("signal_sha256")) sql.exec("ALTER TABLE devices ADD COLUMN signal_sha256 TEXT");
  if (!columns.includes("signal")) sql.exec("ALTER TABLE devices ADD COLUMN signal TEXT");
  // Relay 1.1: the topic named with the APNs token, and the Live Activity token. Added columns only, so 1.0's code reads and writes these tables as before (a rollback keeps working).
  for (const column of ["apns_topic", "live_token", "live_environment"]) if (!columns.includes(column)) sql.exec(`ALTER TABLE devices ADD COLUMN ${column} TEXT`);
  // Down items: `cursor` is the record's store seq, null for a result.
  sql.exec("CREATE TABLE IF NOT EXISTS items (device_id TEXT NOT NULL, n INTEGER NOT NULL, part INTEGER NOT NULL, cursor INTEGER, data TEXT NOT NULL, PRIMARY KEY (device_id, n, part))");
  // Commands up, in the order they arrived (`seq`).
  sql.exec("CREATE TABLE IF NOT EXISTS commands (seq INTEGER NOT NULL, device_id TEXT NOT NULL, id TEXT NOT NULL, part INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (device_id, id, part))");
  for (const table of ["items", "commands"]) {
    if (!columnsOf(sql, table).includes("held_at")) {
      sql.exec(`ALTER TABLE ${table} ADD COLUMN held_at INTEGER`);
      sql.exec(`UPDATE ${table} SET held_at = ? WHERE held_at IS NULL`, Date.now());
    }
  }
  // Relay 1.1: a command handed to an Inbox socket at least once can no longer be taken back. The column
  // defaults to handed, so a row any code that knows no `handed` writes (1.0, before this, or during a rollback
  // to it) counts as handed: 1.0 may have handed it already. 1.1 inserts `handed = 0` itself (`command()`).
  if (!columnsOf(sql, "commands").includes("handed")) sql.exec("ALTER TABLE commands ADD COLUMN handed INTEGER NOT NULL DEFAULT 1");
  // Account ties (src/accounts/ties.ts): `account_sub` and `account_sid` on the mailbox and on each device.
  tieSchema(sql);
  // The devices a removal dropped, by id, with the time: refused re-registration and listed in `hello` for 30 days (src/accounts/ties.ts).
  sql.exec("CREATE TABLE IF NOT EXISTS removed_devices (id TEXT PRIMARY KEY, removed_at INTEGER NOT NULL)");
}
