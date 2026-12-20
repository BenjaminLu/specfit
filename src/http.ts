/** An answer to a request that is not a success: its status, a message the page can show, and a code the page can say in its own language. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}
