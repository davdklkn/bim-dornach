/** Small fetch helpers shared by the departure board and the map. */

/** Same-origin API paths that answered 404 (GitHub Pages has no worker). */
const missing = new Set();

export async function fetchJson(url, { signal, timeout = 10000 } = {}) {
  const ctrl = new AbortController();
  const stop = () => ctrl.abort(signal.reason);
  if (signal?.aborted) stop();
  signal?.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(
    () => ctrl.abort(new DOMException("Zeit abgelaufen", "TimeoutError")),
    timeout,
  );
  try {
    const response = await fetch(url, { signal: ctrl.signal, cache: "no-store" });
    if (!response.ok) {
      const error = new Error(`Auskunft antwortet mit ${response.status}`);
      error.status = response.status;
      throw error;
    }
    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new Error("Die Auskunft hat kein JSON geschickt.");
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

/** Like fetchJson for our own worker, but asks only once if there is no worker. */
export async function fetchApi(path, options) {
  if (missing.has(path)) throw new Error("Kein Worker auf diesem Host.");
  try {
    return await fetchJson(new URL(path, window.location.origin).href, options);
  } catch (error) {
    if (error.status === 404) missing.add(path);
    throw error;
  }
}
