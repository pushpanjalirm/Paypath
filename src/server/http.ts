// Small helpers shared by the route handlers.

export function json(data: unknown, status = 200) {
  return Response.json(data, { status });
}

export function badRequest(error: string | string[], status = 400) {
  return Response.json({ error: Array.isArray(error) ? error.join("\n") : error, errors: Array.isArray(error) ? error : [error] }, { status });
}

/** Wraps a handler so an unexpected error becomes a JSON 500 instead of an HTML page. */
export function handler<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await fn(...args);
    } catch (error) {
      console.error(error);
      return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
    }
  };
}

export type IdContext = { params: Promise<{ id: string }> };

export async function idParam(ctx: IdContext): Promise<number> {
  const { id } = await ctx.params;
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`Invalid id: ${id}`);
  return n;
}

export async function body<T>(req: Request): Promise<T> {
  return (await req.json()) as T;
}
