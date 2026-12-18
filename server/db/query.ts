import oracledb from 'oracledb';

export type DbRow = Record<string, unknown>;

export async function queryRows<T extends DbRow = DbRow>(
  connection: oracledb.Connection,
  sql: string,
  binds: oracledb.BindParameters = {},
): Promise<T[]> {
  const result = await connection.execute<T>(sql, binds, {
    outFormat: oracledb.OUT_FORMAT_OBJECT,
  });
  return result.rows ?? [];
}

export async function withConnection<T>(
  pool: oracledb.Pool,
  action: (connection: oracledb.Connection) => Promise<T>,
): Promise<T> {
  const connection = await pool.getConnection();
  try {
    return await action(connection);
  } finally {
    await connection.close();
  }
}

export async function withTransaction<T>(
  pool: oracledb.Pool,
  action: (connection: oracledb.Connection) => Promise<T>,
): Promise<T> {
  return withConnection(pool, async (connection) => {
    try {
      const result = await action(connection);
      await connection.commit();
      return result;
    } catch (error) {
      try {
        await connection.rollback();
      } catch {
        // Keep the original database or validation error.
      }
      throw error;
    }
  });
}

export function numberValue(value: unknown): number {
  return typeof value === 'number' ? value : Number(value);
}

export function stringValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Date) return value.toISOString();
  return String(value ?? '');
}

export function oracleErrorNumber(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null && 'errorNum' in error) {
    const value = (error as { errorNum?: unknown }).errorNum;
    return typeof value === 'number' ? value : undefined;
  }
  return undefined;
}
