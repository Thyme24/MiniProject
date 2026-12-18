export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export type AsyncHandler = (
  request: import('express').Request,
  response: import('express').Response,
  next: import('express').NextFunction,
) => Promise<unknown>;

export function asyncHandler(handler: AsyncHandler): import('express').RequestHandler {
  return (request, response, next) => {
    void handler(request, response, next).catch(next);
  };
}
