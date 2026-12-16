import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema/index.js";
import { loadDotEnv, resolveDatabaseConnection } from "./connection";

const { Pool } = pg;

// The schema is owned by the SQL migrations in lib/db/drizzle (applied by migrate.ts on API startup and by
// `npm run db:migrate`). Nothing in this module creates or alters tables.
loadDotEnv();

const connection = resolveDatabaseConnection();

console.log(
  `[Database] host=${connection.host} database=${connection.database} ssl=${
    connection.ssl ? (connection.ssl.rejectUnauthorized ? "on(verify)" : "on(no-verify)") : "off"
  }`,
);

const poolConfig: pg.PoolConfig = {
  connectionString: connection.connectionString,
  connectionTimeoutMillis: 15000,
  // Small by default: the managed pooler in front of Postgres has a low connection cap shared by every instance.
  max: parseInt(process.env.DB_POOL_MAX || "10", 10),
  idleTimeoutMillis: 30000,
  ssl: connection.ssl,
};

const pool = new Pool(poolConfig);

// Every session runs in UTC. Timestamps are timestamptz; this keeps date_trunc / ::date / now() in raw SQL
// independent of the server's own time zone.
pool.on("connect", (client) => {
  client.query("SET TIME ZONE 'UTC'").catch(() => {});
});

pool.on("error", (err) => {
  console.warn("[Database] Suppressed pg pool background error:", err?.message || err);
});

// Strip the 'name' property from query objects to avoid PgBouncer transaction-mode
// prepared statement errors.
const originalQuery = pool.query.bind(pool) as any;
pool.query = function (sql: any, params?: any, cb?: any) {
  let queryObj = sql;
  if (typeof sql === "object" && sql !== null) {
    queryObj = { ...sql };
    if ("name" in queryObj) delete queryObj.name;
  }
  const log = (err: any) =>
    console.error("[PostgreSQL Query Error]:", err?.message || err, "\nSQL:", typeof queryObj === "object" ? queryObj.text : queryObj);

  if (typeof params === "function") {
    cb = params;
    params = undefined;
  }
  if (cb) {
    const wrappedCb = (err: any, res: any) => {
      if (err) log(err);
      cb(err, res);
    };
    return params !== undefined ? originalQuery(queryObj, params, wrappedCb) : originalQuery(queryObj, wrappedCb);
  }
  const p = params !== undefined ? originalQuery(queryObj, params) : originalQuery(queryObj);
  return p.catch((err: any) => {
    log(err);
    throw err;
  });
} as any;

const db = drizzle(pool, { schema });

export { pool, db };
export * from "./schema/index.js";
