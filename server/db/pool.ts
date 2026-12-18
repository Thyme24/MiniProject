import oracledb from 'oracledb';
import { env } from '../config/env';

export function createOraclePool(): Promise<oracledb.Pool> {
  return oracledb.createPool({
    user: env.oracleUser,
    password: env.oraclePassword,
    connectString: env.oracleConnectString,
    poolMin: 1,
    poolMax: 10,
    poolIncrement: 1,
    poolTimeout: 60,
  });
}

