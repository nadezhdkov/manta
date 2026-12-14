// An error a route throws on purpose: the status and the code a client sees. Anything else is a 500 that says `internal error`.
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
