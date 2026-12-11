const {
  getSupabaseConfig,
  logMissingSupabaseConfig,
  readJsonBody,
  parseCookies,
  setSessionCookies,
  clearSessionCookies,
  sanitizeUser,
  supabaseAuthRequest,
  validateSession
} = require("./_lib/auth");

function isValidEmail(email) {
  return typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) && email.length <= 254;
}

function getAction(req) {
  const qAction = Array.isArray(req.query?.action) ? req.query.action[0] : req.query?.action;
  if (qAction) return String(qAction).trim().toLowerCase();
  const rawUrl = String(req.url || "");
  try {
    const parsed = new URL(rawUrl, "http://localhost");
    const urlAction = parsed.searchParams.get("action");
    if (urlAction) return urlAction.trim().toLowerCase();
  } catch {
    // Fallback to pathname match
  }
  const urlPath = rawUrl.split("?")[0];
  const m = urlPath.match(/\/api\/auth\/([a-z-]+)$/i);
  return m ? m[1].toLowerCase() : "";
}

function getRequestOrigin(req) {
  const host = req?.headers?.host || "127.0.0.1:3000";
  const protoHeader = String(req?.headers?.["x-forwarded-proto"] || "").split(",")[0].trim();
  const proto = protoHeader || (host.startsWith("127.0.0.1") || host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

function extractAuthError(resObj, fallbackMsg) {
  const d = resObj?.data || {};
  return d.msg || d.error_description || d.message || d.error || fallbackMsg;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  const action = getAction(req);
  const config = getSupabaseConfig();

  if (action === "session") {
    if (req.method !== "GET") {
      return res.status(405).json({ error: "Method not allowed. Use GET." });
    }
    const session = await validateSession(req, res);
    if (session.missingConfig) {
      const missingLabel = (session.missingVars || ["SUPABASE_URL", "SUPABASE_ANON_KEY"]).join(" and ");
      return res.status(503).json({
        authenticated: false,
        missingConfig: true,
        missingVars: session.missingVars,
        error: `Supabase Auth is not configured on the server (missing ${missingLabel}).`
      });
    }
    if (!session.authenticated) {
      return res.status(401).json({ authenticated: false, user: null });
    }
    return res.status(200).json({ authenticated: true, user: session.user });
  }

  if (!config.configured) {
    logMissingSupabaseConfig(`auth:${action || "unknown"}`, config);
    return res.status(503).json({
      error: `Supabase Auth is not configured on the server (missing ${config.missingVars.join(" and ")}).`,
      missingConfig: true,
      missingVars: config.missingVars
    });
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed. Use POST." });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return res.status(400).json({ error: err.message || "Invalid JSON payload." });
  }

  try {
    if (action === "signup") {
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const fullName = String(body.fullName || "").trim().slice(0, 80);

      if (!isValidEmail(email)) {
        return res.status(400).json({ error: "Please enter a valid email address." });
      }
      if (password.length < 6 || password.length > 128) {
        return res.status(400).json({ error: "Password must be between 6 and 128 characters." });
      }

      const redirectTo = `${getRequestOrigin(req)}/`;
      const result = await supabaseAuthRequest(`/signup?redirect_to=${encodeURIComponent(redirectTo)}`, {
        method: "POST",
        body: {
          email,
          password,
          data: fullName ? { full_name: fullName } : {}
        }
      });

      if (!result.ok) {
        return res.status(result.status >= 400 && result.status < 500 ? result.status : 502).json({
          error: extractAuthError(result, "Could not create account.")
        });
      }

      if (result.data?.access_token && result.data?.refresh_token) {
        setSessionCookies(req, res, result.data);
        return res.status(200).json({
          authenticated: true,
          user: sanitizeUser(result.data.user),
          redirectTo: "/dashboard"
        });
      }

      return res.status(200).json({
        authenticated: false,
        confirmationRequired: true,
        message: "Account created! Please check your inbox and confirm your email address before signing in."
      });
    }

    if (action === "login") {
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");

      if (!isValidEmail(email) || !password) {
        return res.status(400).json({ error: "Please enter both a valid email and password." });
      }

      const result = await supabaseAuthRequest("/token?grant_type=password", {
        method: "POST",
        body: { email, password }
      });

      if (!result.ok || !result.data?.access_token) {
        const status = result.status === 400 || result.status === 401 ? 401 : (result.status || 502);
        return res.status(status).json({
          error: extractAuthError(result, "Invalid email or password.")
        });
      }

      setSessionCookies(req, res, result.data);
      return res.status(200).json({
        authenticated: true,
        user: sanitizeUser(result.data.user),
        redirectTo: "/dashboard"
      });
    }

    if (action === "forgot-password") {
      const email = String(body.email || "").trim().toLowerCase();
      if (!isValidEmail(email)) {
        return res.status(400).json({ error: "Please enter a valid email address." });
      }

      const redirectTo = `${getRequestOrigin(req)}/?mode=reset`;
      const result = await supabaseAuthRequest(`/recover?redirect_to=${encodeURIComponent(redirectTo)}`, {
        method: "POST",
        body: { email }
      });

      if (!result.ok) {
        return res.status(result.status >= 400 && result.status < 500 ? result.status : 502).json({
          error: extractAuthError(result, "Could not send password reset email.")
        });
      }

      return res.status(200).json({
        ok: true,
        message: "If an account exists for that email, a password reset link has been sent."
      });
    }

    if (action === "reset-password") {
      const newPassword = String(body.newPassword || "");
      const tokenHash = String(body.tokenHash || "").trim();
      let accessToken = String(body.accessToken || "").trim();
      let refreshToken = String(body.refreshToken || "").trim();

      if (newPassword.length < 6 || newPassword.length > 128) {
        return res.status(400).json({ error: "New password must be between 6 and 128 characters." });
      }

      if (!accessToken && tokenHash) {
        const verifyRes = await supabaseAuthRequest("/verify", {
          method: "POST",
          body: { token_hash: tokenHash, type: "recovery" }
        });
        if (!verifyRes.ok || !verifyRes.data?.access_token) {
          return res.status(401).json({
            error: extractAuthError(verifyRes, "Password reset link is invalid or has expired.")
          });
        }
        accessToken = verifyRes.data.access_token;
        refreshToken = verifyRes.data.refresh_token || "";
      }

      if (!accessToken) {
        const cookies = parseCookies(req);
        accessToken = cookies.b360_access_token || "";
      }

      if (!accessToken) {
        return res.status(401).json({
          error: "Missing or expired password recovery token. Request a new password reset email."
        });
      }

      const updateRes = await supabaseAuthRequest("/user", {
        method: "PUT",
        accessToken,
        body: { password: newPassword }
      });

      if (!updateRes.ok) {
        return res.status(updateRes.status >= 400 && updateRes.status < 500 ? updateRes.status : 502).json({
          error: extractAuthError(updateRes, "Could not update password. Your reset link may have expired.")
        });
      }

      if (accessToken && refreshToken) {
        setSessionCookies(req, res, { access_token: accessToken, refresh_token: refreshToken, expires_in: 3600 });
        return res.status(200).json({
          ok: true,
          authenticated: true,
          redirectTo: "/dashboard",
          message: "Password updated successfully. Redirecting to Bengaluru 360 AI..."
        });
      }

      clearSessionCookies(req, res);
      return res.status(200).json({
        ok: true,
        authenticated: false,
        message: "Password updated successfully. Please sign in with your new password."
      });
    }

    if (action === "logout") {
      const cookies = parseCookies(req);
      const accessToken = cookies.b360_access_token || "";
      if (accessToken) {
        try {
          await supabaseAuthRequest("/logout", { method: "POST", accessToken });
        } catch {
          // Best-effort server revoke; always clear local cookies
        }
      }
      clearSessionCookies(req, res);
      return res.status(200).json({ ok: true, redirectTo: "/" });
    }

    return res.status(404).json({ error: "Unknown auth action." });
  } catch (error) {
    console.error(`Auth handler error (${action}):`, error?.name || error?.message);
    return res.status(502).json({ error: "Could not reach authentication service. Please try again." });
  }
};
