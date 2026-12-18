import { createApp } from './app';
import { env } from './config/env';
import { createOraclePool } from './db/pool';

async function startServer() {
  const pool = await createOraclePool();
  const app = createApp(pool);
  const server = app.listen(env.apiPort, () => {
    console.log(`Shuttle Bus API listening on port ${env.apiPort}`);
  });

  function shutdown(signal: string) {
    console.log(`Received ${signal}; shutting down API`);
    server.close(() => {
      void pool.close(10).finally(() => process.exit(0));
    });
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startServer().catch((error: unknown) => {
  console.error('Unable to start Shuttle Bus API; check environment and Oracle availability.');
  process.exitCode = 1;
});
