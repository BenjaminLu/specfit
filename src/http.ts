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

/** A JSON body is at most this: only the import and the files take more (multipart, up to 20 MB). */
export const MAX_JSON_BYTES = 1024 * 1024;

/** The body of a JSON request as an object; over MAX_JSON_BYTES is 413, not JSON or not an object is 400. */
export async function jsonObject(req: Request): Promise<Record<string, unknown>> {
  const big = () => new HttpError(413, `the body is larger than ${MAX_JSON_BYTES / 1024 / 1024} MB`);
  if (Number(req.headers.get('content-length') ?? 0) > MAX_JSON_BYTES) throw big();
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.byteLength > MAX_JSON_BYTES) throw big();
  let b: unknown;
  try {
    b = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new HttpError(400, 'body is not JSON');
  }
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, 'body is not a JSON object');
  return b as Record<string, unknown>;
}
