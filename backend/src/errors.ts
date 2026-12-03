/** An error that is safe to show to the user, with the HTTP status and a stable code the frontend can check. */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const badRequest = (message: string, code = 'bad_request') => new AppError(400, code, message);
export const unauthorized = (message = 'Please sign in.') => new AppError(401, 'unauthorized', message);
export const notFound = (message: string, code = 'not_found') => new AppError(404, code, message);
export const conflict = (message: string, code = 'conflict') => new AppError(409, code, message);
export const unprocessable = (message: string, code: string) => new AppError(422, code, message);
export const badGateway = (message: string, code = 'provider_error') => new AppError(502, code, message);
