const { Pool } = require("pg");

const connectionTimeoutMillis = 15000;

function createPool(database) {
  return new Pool({ connectionTimeoutMillis, statement_timeout: 2500, ...database });
}

function reportDatabaseError(scope, error) {
  const code = typeof error.code === "string" &&
    /^(?:[0-9A-Z]{5}|E[A-Z]+|[A-Z]+(?:_[A-Z]+)+)$/.test(error.code) ? error.code : null;
  if (code === "42P01") {
    console.error(`[${scope}]`, "missing database relation (42P01); run the database migrations");
  } else if (code === "ETIMEDOUT" ||
    /^(?:Connection terminated due to connection timeout|timeout exceeded when trying to connect)/i.test(error.message)) {
    console.error(`[${scope}]`, "database connection timeout");
  } else if (code === "ECONNREFUSED" || code === "ECONNRESET" ||
    code === "ENETUNREACH" || code === "EHOSTUNREACH" || code === "ENOTFOUND" || code === "EAI_AGAIN" ||
    code === "57P01" || code === "57P02" || code === "57P03" || code?.startsWith("08") ||
    /^Connection terminated/i.test(error.message)) {
    console.error(`[${scope}]`, `database connection failure${code ? ` (${code})` : ""}`);
  } else {
    console.error(`[${scope}]`, `database operation failed${code ? ` (${code})` : ""}`);
  }
}

module.exports = { createPool, connectionTimeoutMillis, reportDatabaseError };
