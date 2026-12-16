/** An answer to a request that is not a success: its status, and a message the page can show. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
