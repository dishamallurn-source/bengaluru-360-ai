let recoveryAccessToken = "";
let recoveryRefreshToken = "";
let recoveryTokenHash = "";

function setAuthStatus(type, message, showSpinner = false) {
  const el = document.getElementById("authStatus");
  el.className = `status-bar ${type}`;
  el.innerHTML = "";
  if (showSpinner) {
    const sp = document.createElement("span");
    sp.className = "spinner";
    el.appendChild(sp);
  }
  const span = document.createElement("span");
  span.textContent = message;
  el.appendChild(span);
}

function clearAuthStatus() {
  const el = document.getElementById("authStatus");
  el.className = "status-bar hidden";
  el.innerHTML = "";
}

async function safeReadJson(response) {
  const raw = await response.text();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { error: `Server returned HTTP ${response.status} (non-JSON response).` };
  }
}

function togglePassword(inputId, btn) {
  const input = document.getElementById(inputId);
  if (!input) return;
  const isHidden = input.type === "password";
  input.type = isHidden ? "text" : "password";
  btn.textContent = isHidden ? "Hide" : "Show";
}

function setAuthView(view) {
  clearAuthStatus();
  const forms = {
    login: document.getElementById("loginForm"),
    signup: document.getElementById("signupForm"),
    forgot: document.getElementById("forgotForm"),
    reset: document.getElementById("resetForm")
  };

  Object.entries(forms).forEach(([key, form]) => {
    if (form) form.classList.toggle("hidden", key !== view);
  });

  const tabsEl = document.getElementById("authTabs");
  const showTabs = view === "login" || view === "signup";
  tabsEl.classList.toggle("hidden", !showTabs);

  const tabLogin = document.getElementById("tabLogin");
  const tabSignup = document.getElementById("tabSignup");
  tabLogin.classList.toggle("active", view === "login");
  tabSignup.classList.toggle("active", view === "signup");
  tabLogin.setAttribute("aria-selected", String(view === "login"));
  tabSignup.setAttribute("aria-selected", String(view === "signup"));

  const titleEl = document.getElementById("authCardTitle");
  const subEl = document.getElementById("authCardSub");

  if (view === "login") {
    titleEl.textContent = "Welcome back";
    subEl.textContent = "Sign in with your email and password to access the Bengaluru 360 AI dashboard.";
  } else if (view === "signup") {
    titleEl.textContent = "Create your account";
    subEl.textContent = "Get personalised Bengaluru itineraries, stay comparisons, and live Mandi insights.";
  } else if (view === "forgot") {
    titleEl.textContent = "Reset your password";
    subEl.textContent = "Enter your email address and we'll send a Supabase password reset link.";
  } else if (view === "reset") {
    titleEl.textContent = "Set a new password";
    subEl.textContent = "Choose a strong new password (at least 6 characters) for your account.";
  }
}

function detectRecoveryParams() {
  const query = new URLSearchParams(window.location.search);
  const hashStr = window.location.hash.replace(/^#/, "");
  const hashParams = new URLSearchParams(hashStr);

  const type = query.get("type") || hashParams.get("type");
  const mode = query.get("mode");
  recoveryAccessToken = hashParams.get("access_token") || "";
  recoveryRefreshToken = hashParams.get("refresh_token") || "";
  recoveryTokenHash = query.get("token_hash") || "";

  if (type === "recovery" || mode === "reset" || recoveryAccessToken || recoveryTokenHash) {
    setAuthView("reset");
    if (hashStr) {
      history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    if (!recoveryAccessToken && !recoveryTokenHash) {
      setAuthStatus("warn", "Open the password reset link directly from your email so your recovery token is included.");
    }
    return true;
  }
  return false;
}

async function checkExistingSession() {
  if (detectRecoveryParams()) return;

  const checkBar = document.getElementById("authSessionCheck");
  checkBar.classList.remove("hidden");
  try {
    const resp = await fetch("/api/auth/session", { credentials: "same-origin" });
    const data = await safeReadJson(resp);
    if (resp.ok && data?.authenticated) {
      window.location.replace("/dashboard");
      return;
    }
    if (resp.status === 503 && data?.missingConfig) {
      setAuthStatus("warn", data.error || "Supabase Auth environment variables are not configured on the server.");
    }
  } catch {
    // Stay on login form if session check fails
  } finally {
    checkBar.classList.add("hidden");
  }
}

async function handleLogin(e) {
  e.preventDefault();
  const btn = document.getElementById("loginSubmitBtn");
  const email = document.getElementById("loginEmail").value.trim();
  const password = document.getElementById("loginPassword").value;

  btn.disabled = true;
  setAuthStatus("loading", "Signing in securely...", true);

  try {
    const resp = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ email, password })
    });
    const data = await safeReadJson(resp);
    if (!resp.ok) throw new Error(data.error || "Sign in failed.");

    setAuthStatus("success", "Signed in! Opening Bengaluru 360 AI...");
    window.location.replace(data.redirectTo || "/dashboard");
  } catch (err) {
    setAuthStatus("error", err.message || "Could not sign in.");
  } finally {
    btn.disabled = false;
  }
}

async function handleSignup(e) {
  e.preventDefault();
  const btn = document.getElementById("signupSubmitBtn");
  const fullName = document.getElementById("signupName").value.trim();
  const email = document.getElementById("signupEmail").value.trim();
  const password = document.getElementById("signupPassword").value;
  const confirm = document.getElementById("signupConfirm").value;

  if (password !== confirm) {
    setAuthStatus("error", "Passwords do not match.");
    return;
  }

  btn.disabled = true;
  setAuthStatus("loading", "Creating your account...", true);

  try {
    const resp = await fetch("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ fullName, email, password })
    });
    const data = await safeReadJson(resp);
    if (!resp.ok) throw new Error(data.error || "Could not create account.");

    if (data.authenticated) {
      setAuthStatus("success", "Account created! Redirecting to dashboard...");
      window.location.replace(data.redirectTo || "/dashboard");
      return;
    }

    setAuthStatus("success", data.message || "Account created! Please check your email to confirm before signing in.");
  } catch (err) {
    setAuthStatus("error", err.message || "Sign up failed.");
  } finally {
    btn.disabled = false;
  }
}

async function handleForgotPassword(e) {
  e.preventDefault();
  const btn = document.getElementById("forgotSubmitBtn");
  const email = document.getElementById("forgotEmail").value.trim();

  btn.disabled = true;
  setAuthStatus("loading", "Sending password reset link...", true);

  try {
    const resp = await fetch("/api/auth/forgot-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email })
    });
    const data = await safeReadJson(resp);
    if (!resp.ok) throw new Error(data.error || "Could not send reset link.");

    setAuthStatus("success", data.message || "Password reset email sent. Check your inbox.");
  } catch (err) {
    setAuthStatus("error", err.message || "Failed to request password reset.");
  } finally {
    btn.disabled = false;
  }
}

async function handleResetPassword(e) {
  e.preventDefault();
  const btn = document.getElementById("resetSubmitBtn");
  const newPassword = document.getElementById("resetPassword").value;
  const confirm = document.getElementById("resetConfirm").value;

  if (newPassword !== confirm) {
    setAuthStatus("error", "Passwords do not match.");
    return;
  }

  btn.disabled = true;
  setAuthStatus("loading", "Updating password...", true);

  try {
    const resp = await fetch("/api/auth/reset-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        newPassword,
        accessToken: recoveryAccessToken,
        refreshToken: recoveryRefreshToken,
        tokenHash: recoveryTokenHash
      })
    });
    const data = await safeReadJson(resp);
    if (!resp.ok) throw new Error(data.error || "Could not update password.");

    setAuthStatus("success", data.message || "Password updated.");
    if (data.authenticated) {
      window.location.replace(data.redirectTo || "/dashboard");
    } else {
      setTimeout(() => setAuthView("login"), 1400);
    }
  } catch (err) {
    setAuthStatus("error", err.message || "Password reset failed.");
  } finally {
    btn.disabled = false;
  }
}

checkExistingSession();
