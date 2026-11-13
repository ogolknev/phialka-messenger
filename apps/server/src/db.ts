import { SQL } from "bun"
import { mkdir } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

export async function openDatabase(url = process.env.DATABASE_URL) {
  const dataPath = fileURLToPath(new URL("../data/phialka.sqlite", import.meta.url))
  const connection = url ?? `sqlite://${dataPath}`
  const sqlite = connection.startsWith("sqlite:") || connection === ":memory:"
  if (sqlite && connection !== ":memory:") {
    const filename = connection.replace(/^sqlite:\/\//, "").split("?")[0]
    await mkdir(dirname(filename), { recursive: true })
  }
  const db = new SQL(connection)
  if (sqlite) {
    await db.unsafe("PRAGMA foreign_keys = ON")
    await db.unsafe("PRAGMA journal_mode = WAL")
    await db.unsafe("PRAGMA busy_timeout = 5000")
  }
  await db.begin(async (tx) => {
    // Serialize schema setup when several PostgreSQL workers start together.
    if (!sqlite) await tx`SELECT pg_advisory_xact_lock(814283)`
    await tx.unsafe("CREATE TABLE IF NOT EXISTS migrations (version INTEGER PRIMARY KEY)")
    const applied = await tx`SELECT version FROM migrations WHERE version = 1`
    if (applied.length) return
    const schema = await Bun.file(join(import.meta.dir, "migrations/001_init.sql")).text()
    for (const statement of schema.split(";").filter((part) => part.trim())) {
      await tx.unsafe(statement)
    }
    await tx`INSERT INTO migrations (version) VALUES (1)`
  })
  return db
}
