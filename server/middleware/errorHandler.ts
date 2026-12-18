import { ErrorRequestHandler } from 'express';
import { HttpError } from '../http/errors';

export const errorHandler: ErrorRequestHandler = (error, _request, response, _next) => {
  if (error instanceof HttpError) {
    response.status(error.statusCode).json({ error: error.message });
    return;
  }
  // Log only sanitized error metadata; never log request bodies or bind values.
  const details = typeof error === 'object' && error !== null
    ? error as { name?: unknown; code?: unknown; errorNum?: unknown }
    : {};
  console.error('Unhandled API error', {
    name: typeof details.name === 'string' ? details.name : 'Error',
    code: typeof details.code === 'string' ? details.code : undefined,
    errorNum: typeof details.errorNum === 'number' ? details.errorNum : undefined,
  });
  response.status(500).json({ error: 'Internal server error' });
};
