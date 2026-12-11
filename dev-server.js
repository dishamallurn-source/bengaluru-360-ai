const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const agentHandler = require("./api/agent");
const mandiHandler = require("./api/mandi");
const authHandler = require("./api/auth");
const dashboardHandler = require("./api/dashboard");

const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon"
};

function enhanceRes(res) {
  res.status = function status(code) {
    res.statusCode = code;
    return res;
  };
  res.json = function json(payload) {
    if (!res.getHeader("Content-Type")) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
    }
    res.end(JSON.stringify(payload));
    return res;
  };
  res.send = function send(payload) {
    res.end(payload);
    return res;
  };
  return res;
}

const server = http.createServer(async (req, res) => {
  enhanceRes(res);
  const parsed = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  req.query = Object.fromEntries(parsed.searchParams.entries());

  if (parsed.pathname === "/api/agent") {
    return agentHandler(req, res);
  }
  if (parsed.pathname === "/api/mandi") {
    return mandiHandler(req, res);
  }
  if (parsed.pathname === "/api/auth" || parsed.pathname.startsWith("/api/auth/")) {
    return authHandler(req, res);
  }
  if (parsed.pathname === "/dashboard" || parsed.pathname === "/dashboard/") {
    return dashboardHandler(req, res);
  }

  const relPath = parsed.pathname === "/" ? "index.html" : parsed.pathname.replace(/^\/+/, "");
  const safePath = path.resolve(ROOT, relPath);

  // Prevent path traversal and block direct static reads of api/, views/, test/, or dotfiles
  if (
    !safePath.startsWith(ROOT + path.sep) ||
    relPath.startsWith("api/") ||
    relPath.startsWith("views/") ||
    relPath.startsWith("test/") ||
    path.basename(safePath).startsWith(".")
  ) {
    res.statusCode = 403;
    return res.end("Forbidden");
  }

  if (fs.existsSync(safePath) && fs.statSync(safePath).isFile()) {
    const ext = path.extname(safePath).toLowerCase();
    res.setHeader("Content-Type", MIME_TYPES[ext] || "application/octet-stream");
    res.statusCode = 200;
    return fs.createReadStream(safePath).pipe(res);
  }

  res.statusCode = 404;
  res.end("Not found");
});

if (require.main === module) {
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`Bengaluru 360 AI local server running at http://127.0.0.1:${PORT}`);
  });
}

module.exports = { server, enhanceRes };
