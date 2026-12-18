import { Router } from 'express';
import oracledb from 'oracledb';

export function createHealthRouter(pool: oracledb.Pool): Router {
  const router = Router();

  router.get('/health', async (_request, response) => {
    let connection: oracledb.Connection | undefined;
    try {
      connection = await pool.getConnection();
      await connection.execute('SELECT 1 FROM DUAL');
      response.status(200).json({
        status: 'ok',
        checks: { api: 'ok', database: 'ok' },
      });
    } catch {
      response.status(503).json({
        status: 'error',
        checks: { api: 'ok', database: 'unavailable' },
      });
    } finally {
      if (connection) {
        try {
          await connection.close();
        } catch {
          // Preserve the health response; pool connection errors are surfaced separately.
        }
      }
    }
  });

  return router;
}
