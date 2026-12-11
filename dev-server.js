const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const agentHandler = require("./api/agent");
const mandiHandler = require("./api/mandi");

const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;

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
  if (parsed.pathname === "/" || parsed.pathname === "/index.html") {
    const htmlPath = path.join(ROOT, "index.html");
    const html = fs.readFileSync(htmlPath, "utf8");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.statusCode = 200;
    return res.end(html);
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
