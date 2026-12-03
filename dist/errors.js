/** An error that is safe to show to the user, with the HTTP status and a stable code the frontend can check. */
export class AppError extends Error {
    status;
    code;
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}
export const badRequest = (message, code = 'bad_request') => new AppError(400, code, message);
export const unauthorized = (message = 'Please sign in.') => new AppError(401, 'unauthorized', message);
export const notFound = (message, code = 'not_found') => new AppError(404, code, message);
export const conflict = (message, code = 'conflict') => new AppError(409, code, message);
export const unprocessable = (message, code) => new AppError(422, code, message);
export const badGateway = (message, code = 'provider_error') => new AppError(502, code, message);
