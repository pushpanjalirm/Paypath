// fetch() wrapper for the app's own JSON API: throws with the server's message.
export async function api<T = unknown>(url: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const response = await fetch(url, {
    method: init?.method ?? (init?.body !== undefined ? "POST" : "GET"),
    headers: init?.body !== undefined ? { "content-type": "application/json" } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error((data as { error?: string }).error ?? `Request failed (${response.status})`) as Error & { errors?: string[] };
    error.errors = (data as { errors?: string[] }).errors;
    throw error;
  }
  return data as T;
}
