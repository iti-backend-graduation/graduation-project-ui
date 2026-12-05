import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL(".", import.meta.url)));
const port = Number(process.env.PORT ?? 4173);
const target = new URL(process.env.API_TARGET ?? "http://localhost:8080");

if (!["http:", "https:"].includes(target.protocol)) {
  throw new Error("API_TARGET must use http or https.");
}

const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

const hopByHopHeaders = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function proxyApi(req, res) {
  const outgoingHeaders = { ...req.headers, host: target.host };
  for (const header of hopByHopHeaders) delete outgoingHeaders[header];

  const proxy = (target.protocol === "https:" ? httpsRequest : httpRequest)(
    new URL(req.url, target),
    { method: req.method, headers: outgoingHeaders },
    (upstream) => {
      const responseHeaders = {};
      for (const [name, value] of Object.entries(upstream.headers)) {
        if (!hopByHopHeaders.has(name)) responseHeaders[name] = value;
      }
      res.writeHead(upstream.statusCode ?? 502, responseHeaders);
      upstream.pipe(res);
    },
  );

  proxy.on("error", (error) => {
    console.error(`API proxy error: ${error.message}`);
    if (!res.headersSent) {
      res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
      res.end("Backend unavailable. Check that the API is running and API_TARGET is correct.");
    }
  });

  req.pipe(proxy);
}

async function serveFile(req, res, pathname) {
  const requestedPath = pathname === "/" ? "/index.html" : decodeURIComponent(pathname);
  const filePath = resolve(root, `.${requestedPath}`);
  if (filePath !== root && !filePath.startsWith(`${root}${sep}`)) {
    res.writeHead(403).end("Forbidden");
    return;
  }

  try {
    const body = await readFile(filePath);
    res.writeHead(200, {
      "content-type": mimeTypes[extname(filePath)] ?? "application/octet-stream",
      "x-content-type-options": "nosniff",
    });
    if (req.method === "HEAD") res.end();
    else res.end(body);
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "EISDIR") throw error;
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found");
  }
}

const server = createServer((req, res) => {
  const pathname = new URL(req.url, "http://localhost").pathname;
  if (pathname.startsWith("/api/") || pathname === "/actuator/health" || pathname.startsWith("/actuator/health/")) {
    proxyApi(req, res);
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { allow: "GET, HEAD" }).end("Method not allowed");
    return;
  }

  serveFile(req, res, pathname).catch((error) => {
    console.error(`Static file error: ${error.message}`);
    if (!res.headersSent) res.writeHead(500).end("Unable to serve this page.");
  });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Copilot UI: http://127.0.0.1:${port}`);
  console.log(`Backend API: ${target.origin}`);
});
