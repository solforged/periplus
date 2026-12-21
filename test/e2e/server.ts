// Fixture server: serves test/e2e/fixtures/* on 127.0.0.1 with a random port. Browsers reach it as
// http://localhost:<port>/ (main origin), http://127.0.0.1:<port>/ (cross-origin iframes) and
// http://excluded.localhost:<port>/ (the excluded host) and http://page-first.localhost:<port>/ (a site whose
// own shortcuts come first); *.localhost resolves to loopback in Chromium.
import { join, resolve, sep } from "node:path";

const FIXTURES = resolve(import.meta.dir, "fixtures");

export type Host = "localhost" | "127.0.0.1" | "excluded.localhost" | "page-first.localhost";

export interface FixtureServer {
  readonly port: number;
  /** Absolute URL of a fixture path such as "/scroll.html". */
  url(path: string, host?: Host): string;
  stop(): Promise<void>;
}

/** `generated` maps URL paths to HTML served from memory (used by the benchmark). */
export function serveFixtures(generated: Record<string, string> = {}): FixtureServer {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const path = decodeURIComponent(new URL(req.url).pathname);
      const headers = { "cache-control": "no-store" };
      const body = generated[path];
      if (body !== undefined) return new Response(body, { headers: { ...headers, "content-type": "text/html; charset=utf-8" } });
      const file = resolve(join(FIXTURES, path === "/" ? "index.html" : path));
      if (!file.startsWith(FIXTURES + sep)) return new Response("forbidden", { status: 403 });
      const blob = Bun.file(file);
      if (!(await blob.exists())) return new Response("not found", { status: 404 });
      return new Response(blob, { headers });
    },
  });
  const port = server.port;
  if (port === undefined) throw new Error("fixture server did not bind a port");
  return {
    port,
    url: (path, host = "localhost") => `http://${host}:${port}${path}`,
    stop: () => server.stop(true),
  };
}
