import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Wraps fetch with an on-disk cache of successful GET responses, keyed by URL.
 * Only public, unauthenticated data is cached (the harvest runs without a token
 * by default); the token header is never part of the key or the stored file.
 */
export function cachingFetch(dir: string, inner: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const key = createHash("sha256").update(url).digest("hex");
    const path = join(dir, key.slice(0, 2), `${key}.json`);
    try {
      const hit = JSON.parse(await readFile(path, "utf8")) as {
        body: string;
        nextPage: string | null;
      };
      const headers = new Headers();
      if (hit.nextPage) headers.set("x-next-page", hit.nextPage);
      return new Response(hit.body, { status: 200, headers });
    } catch {
      // cache miss
    }
    const res = await inner(input, init);
    if (res.status !== 200) return res;
    const body = await res.text();
    const nextPage = res.headers.get("x-next-page");
    await mkdir(join(dir, key.slice(0, 2)), { recursive: true });
    await writeFile(path, JSON.stringify({ url, body, nextPage }));
    const headers = new Headers();
    if (nextPage) headers.set("x-next-page", nextPage);
    return new Response(body, { status: 200, headers });
  };
}
