const { readdir, readFile } = require("node:fs/promises");
const { join } = require("node:path");
const { Client } = require("pg");
const { loadConfig } = require("../lib/config");
const { connectionTimeoutMillis, reportDatabaseError } = require("../lib/db");

async function migrate() {
  const files = (await readdir(__dirname)).filter((file) => /^\d+_.*\.sql$/.test(file)).sort();
  const migrations = await Promise.all(files.map((file) => readFile(join(__dirname, file), "utf8")));
  const client = new Client({ ...loadConfig().database, connectionTimeoutMillis });
  try {
    await client.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SELECT pg_advisory_xact_lock(1937337955, 1)");
    for (const sql of migrations) await client.query(sql);
    await client.query("COMMIT");
    console.log(`Database schema ready: ${files.join(", ")}`);
  } finally {
    await client.end();
  }
}

migrate().catch((error) => {
  reportDatabaseError("migrate", error);
  process.exitCode = 1;
});
