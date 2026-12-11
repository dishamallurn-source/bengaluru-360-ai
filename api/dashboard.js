const fs = require("node:fs");
const path = require("node:path");
const { validateSession } = require("./_lib/auth");

const DASHBOARD_PATH = path.resolve(__dirname, "..", "views", "dashboard.html");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");

  if (req.method !== "GET" && req.method !== "HEAD") {
    return res.status(405).json({ error: "Method not allowed. Use GET." });
  }

  const session = await validateSession(req, res);
  if (!session.authenticated) {
    res.statusCode = 302;
    res.setHeader("Location", "/");
    return res.end();
  }

  try {
    const html = fs.readFileSync(DASHBOARD_PATH, "utf8");
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.end(req.method === "HEAD" ? undefined : html);
  } catch (err) {
    console.error("Failed to read dashboard template:", err?.message);
    return res.status(500).send("Dashboard unavailable.");
  }
};
