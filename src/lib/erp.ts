import sql from "mssql";

/**
 * Read-only connection to the institution's ERP (MSSQL).
 *
 * .env:
 *   ERP_DATABASE_URL="Server=MARSHMELLO,1433;Database=ERP_DB_NAME;User Id=tams_reader;Password=...;Encrypt=false;TrustServerCertificate=true"
 *
 * Named instance (e.g. SQLEXPRESS): Server=MARSHMELLO\SQLEXPRESS  (needs SQL Browser running)
 */

const globalForErp = globalThis as unknown as {
  erpPool?: Promise<sql.ConnectionPool>;
};

export function getErpPool(): Promise<sql.ConnectionPool> {
  const connectionString = process.env.ERP_DATABASE_URL;
  if (!connectionString) {
    throw new Error("ERP_DATABASE_URL is not set");
  }

  if (!globalForErp.erpPool) {
    const pool = new sql.ConnectionPool(connectionString);
    pool.on("error", () => {
      // Drop the cached pool so the next call reconnects.
      globalForErp.erpPool = undefined;
    });
    globalForErp.erpPool = pool.connect().catch((err) => {
      globalForErp.erpPool = undefined;
      throw err;
    });
  }

  return globalForErp.erpPool;
}

export { sql };