import express from 'express';
import oracledb from 'oracledb';
import { errorHandler } from './middleware/errorHandler';
import { createAuthRouter } from './routes/auth';
import { createAdminRouter } from './routes/admin';
import { createBookingsRouter } from './routes/bookings';
import { createCatalogRouter } from './routes/catalog';
import { createDriverRouter } from './routes/driver';
import { createHealthRouter } from './routes/health';

export function createApp(pool: oracledb.Pool) {
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/auth', createAuthRouter(pool));
  app.use('/api/admin', createAdminRouter(pool));
  app.use('/api', createCatalogRouter(pool));
  app.use('/api/bookings', createBookingsRouter(pool));
  app.use('/api/driver', createDriverRouter(pool));
  app.use('/api', createHealthRouter(pool));
  app.use(errorHandler);

  return app;
}
