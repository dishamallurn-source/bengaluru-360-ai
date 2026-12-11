const AUTH_TIMEOUT_MS = 10000;

function getSupabaseConfig() {
  const url = (
    process.env.SUPABASE_URL ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    ""
  ).trim().replace(/\/+$/, "");

  const anonKey = (
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    ""
  ).trim();

  const missingVars = [];
  if (!url) missingVars.push("SUPABASE_URL");
  if (!anonKey) missingVars.push("SUPABASE_ANON_KEY");

  return {
    url,
    anonKey,
    configured: Boolean(url && anonKey),
    missingVars,
    presence: {
      SUPABASE_URL: Boolean((process.env.SUPABASE_URL || "").trim()),
      NEXT_PUBLIC_SUPABASE_URL: Boolean((process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim()),
      SUPABASE_ANON_KEY: Boolean((process.env.SUPABASE_ANON_KEY || "").trim()),
      SUPABASE_PUBLISHABLE_KEY: Boolean((process.env.SUPABASE_PUBLISHABLE_KEY || "").trim()),
      NEXT_PUBLIC_SUPABASE_ANON_KEY: Boolean((process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "").trim()),
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: Boolean((process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || "").trim()),
      vercelEnv: process.env.VERCEL_ENV || "local"
    }
  };
}

function logMissingSupabaseConfig(context, config) {
  console.error(`Supabase auth config missing (${context}):`, JSON.stringify(config.presence));
}

async function readJsonBody(req) {
  if (Buffer.isBuffer(req.body)) {
    const raw = req.body.toString("utf8").trim();
    return raw ? JSON.parse(raw) : {};
  }
  if (req.body && typeof req.body === "object") {
    return req.body;
  }
  if (typeof req.body === "string") {
    return req.body.trim() ? JSON.parse(req.body) : {};
  }
  if (typeof req.on !== "function") {
    return {};
  }

  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", chunk => {
      raw += chunk;
      if (raw.length > 100_000) {
        reject(new Error("Request body too large."));
      }
    });
    req.on("end", () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON request body."));
      }
    });
    req.on("error", reject);
  });
}

function parseCookies(req) {
  const header = req?.headers?.cookie || "";
  const cookies = {};
  if (!header) return cookies;
  header.split(";").forEach(part => {
    const idx = part.indexOf("=");
    if (idx === -1) return;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  });
  return cookies;
}

function isSecureRequest(req) {
  const proto = String(req?.headers?.["x-forwarded-proto"] || "").toLowerCase();
  if (proto === "https") return true;
  if (process.env.VERCEL === "1" || process.env.NODE_ENV === "production") {
    const host = String(req?.headers?.host || "");
    if (!host.startsWith("127.0.0.1") && !host.startsWith("localhost")) return true;
  }
  return false;
}

function buildCookie(name, value, maxAgeSeconds, secure) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

function setSessionCookies(req, res, session) {
  const secure = isSecureRequest(req);
  const accessMaxAge = Math.max(60, Number(session?.expires_in) || 3600);
  const refreshMaxAge = 60 * 60 * 24 * 30;
  const cookies = [
    buildCookie("b360_access_token", session.access_token || "", accessMaxAge, secure),
    buildCookie("b360_refresh_token", session.refresh_token || "", refreshMaxAge, secure)
  ];
  res.setHeader("Set-Cookie", cookies);
}

function clearSessionCookies(req, res) {
  const secure = isSecureRequest(req);
  res.setHeader("Set-Cookie", [
    buildCookie("b360_access_token", "", 0, secure),
    buildCookie("b360_refresh_token", "", 0, secure)
  ]);
}

function sanitizeUser(user) {
  if (!user || typeof user !== "object") return null;
  return {
    id: user.id || "",
    email: user.email || "",
    fullName: user.user_metadata?.full_name || ""
  };
}

async function supabaseAuthRequest(path, { method = "GET", body = null, accessToken = null } = {}) {
  const { url, anonKey, configured } = getSupabaseConfig();
  if (!configured) {
    return {
      ok: false,
      status: 503,
      missingConfig: true,
      data: { error: "Supabase Auth is not configured on the server (missing SUPABASE_URL or SUPABASE_ANON_KEY)." }
    };
  }

  const headers = {
    apikey: anonKey,
    Accept: "application/json"
  };
  if (body !== null) headers["Content-Type"] = "application/json";
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

  const response = await fetch(`${url}/auth/v1${path}`, {
    method,
    headers,
    signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
    body: body !== null ? JSON.stringify(body) : undefined
  });

  const rawText = await response.text();
  let data = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      data = { error: `Unexpected non-JSON response from Supabase Auth (HTTP ${response.status}).` };
    }
  }

  return { ok: response.ok, status: response.status, data };
}

async function validateSession(req, res) {
  const config = getSupabaseConfig();
  if (!config.configured) {
    logMissingSupabaseConfig("validateSession", config);
    return {
      authenticated: false,
      missingConfig: true,
      missingVars: config.missingVars,
      user: null
    };
  }

  const cookies = parseCookies(req);
  const accessToken = cookies.b360_access_token || "";
  const refreshToken = cookies.b360_refresh_token || "";

  if (!accessToken && !refreshToken) {
    return { authenticated: false, user: null };
  }

  if (accessToken) {
    try {
      const userRes = await supabaseAuthRequest("/user", { method: "GET", accessToken });
      if (userRes.ok && userRes.data?.id) {
        return { authenticated: true, accessToken, user: sanitizeUser(userRes.data) };
      }
    } catch (err) {
      console.error("Supabase /user check failed:", err?.name || err?.message);
    }
  }

  if (refreshToken) {
    try {
      const refreshRes = await supabaseAuthRequest("/token?grant_type=refresh_token", {
        method: "POST",
        body: { refresh_token: refreshToken }
      });
      if (refreshRes.ok && refreshRes.data?.access_token && refreshRes.data?.user?.id) {
        if (res && typeof res.setHeader === "function") {
          setSessionCookies(req, res, refreshRes.data);
        }
        return {
          authenticated: true,
          accessToken: refreshRes.data.access_token,
          user: sanitizeUser(refreshRes.data.user)
        };
      }
    } catch (err) {
      console.error("Supabase token refresh failed:", err?.name || err?.message);
    }
  }

  if (res && typeof res.setHeader === "function") {
    clearSessionCookies(req, res);
  }
  return { authenticated: false, user: null };
}

async function requireAuth(req, res) {
  const session = await validateSession(req, res);
  if (session.missingConfig) {
    const missingLabel = (session.missingVars || ["SUPABASE_URL", "SUPABASE_ANON_KEY"]).join(" and ");
    res.status(503).json({
      error: `Authentication service is not configured on the server (missing ${missingLabel}).`,
      missingConfig: true,
      missingVars: session.missingVars
    });
    return null;
  }
  if (!session.authenticated) {
    res.status(401).json({
      error: "Authentication required. Please sign in to continue.",
      unauthenticated: true
    });
    return null;
  }
  return session;
}

module.exports = {
  getSupabaseConfig,
  logMissingSupabaseConfig,
  readJsonBody,
  parseCookies,
  setSessionCookies,
  clearSessionCookies,
  sanitizeUser,
  supabaseAuthRequest,
  validateSession,
  requireAuth
};
