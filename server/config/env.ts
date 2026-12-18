import 'dotenv/config';

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

const portValue = Number(process.env.API_PORT ?? '3001');
if (!Number.isInteger(portValue) || portValue < 1 || portValue > 65535) {
  throw new Error('API_PORT must be an integer between 1 and 65535');
}

export const env = {
  oracleUser: required('ORACLE_USER'),
  oraclePassword: required('ORACLE_PASSWORD'),
  oracleConnectString: required('ORACLE_CONNECT_STRING'),
  apiPort: portValue,
  nodeEnv: process.env.NODE_ENV ?? 'development',
};
