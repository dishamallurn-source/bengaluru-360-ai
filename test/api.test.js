const test = require("node:test");
const assert = require("node:assert/strict");

const agentHandler = require("../api/agent");
const mandiHandler = require("../api/mandi");
const authHandler = require("../api/auth");
const dashboardHandler = require("../api/dashboard");

function createMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    rawBody: null,
    setHeader(k, v) {
      this.headers[k] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    send(payload) {
      this.rawBody = payload;
      return this;
    },
    end(payload) {
      if (payload !== undefined) this.rawBody = payload;
      return this;
    }
  };
}

function formatDmy(daysAgo) {
  const dt = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const yyyy = dt.getUTCFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function withSupabaseEnv(fn) {
  return async () => {
    const prevUrl = process.env.SUPABASE_URL;
    const prevAnon = process.env.SUPABASE_ANON_KEY;
    process.env.SUPABASE_URL = "https://mockproj.supabase.co";
    process.env.SUPABASE_ANON_KEY = "mock-anon-key";
    try {
      await fn();
    } finally {
      if (prevUrl === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = prevUrl;
      if (prevAnon === undefined) delete process.env.SUPABASE_ANON_KEY;
      else process.env.SUPABASE_ANON_KEY = prevAnon;
    }
  };
}

function mockAuthUserFetch(delegateFetch) {
  return async (url, init) => {
    if (String(url).startsWith("https://mockproj.supabase.co/auth/v1/user")) {
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({ id: "user-123", email: "explorer@example.com", user_metadata: { full_name: "Asha" } });
        }
      };
    }
    return delegateFetch(url, init);
  };
}

const AUTH_HEADERS = { cookie: "b360_access_token=valid-jwt-token" };

// =========================================================
// Auth & Protected Route Tests
// =========================================================
test("authHandler reports 503 with missingVars and logs presence booleans only (never secret values)", async () => {
  const prevUrl = process.env.SUPABASE_URL;
  const prevAnon = process.env.SUPABASE_ANON_KEY;
  const prevErr = console.error;
  delete process.env.SUPABASE_URL;
  process.env.SUPABASE_ANON_KEY = "super-secret-anon-value-do-not-log";

  const logged = [];
  console.error = (...args) => logged.push(args.join(" "));

  try {
    const res = createMockRes();
    await authHandler({ method: "GET", url: "/api/auth?action=session" }, res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.missingConfig, true);
    assert.deepEqual(res.body.missingVars, ["SUPABASE_URL"]);
    assert.match(res.body.error, /missing SUPABASE_URL/);
    assert.equal(logged.length, 1);
    assert.match(logged[0], /"SUPABASE_URL":false/);
    assert.match(logged[0], /"SUPABASE_ANON_KEY":true/);
    assert.equal(logged[0].includes("super-secret-anon-value-do-not-log"), false);
  } finally {
    console.error = prevErr;
    if (prevUrl !== undefined) process.env.SUPABASE_URL = prevUrl;
    if (prevAnon === undefined) delete process.env.SUPABASE_ANON_KEY;
    else process.env.SUPABASE_ANON_KEY = prevAnon;
  }
});

test("authHandler accepts NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY via Vercel rewrite query", async () => {
  const prevUrl = process.env.SUPABASE_URL;
  const prevAnon = process.env.SUPABASE_ANON_KEY;
  const prevPubUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevPubAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_ANON_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mockproj.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock-public-anon";

  try {
    const res = createMockRes();
    await authHandler({ method: "GET", url: "/api/auth?action=session", headers: {} }, res);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.authenticated, false);
  } finally {
    if (prevUrl !== undefined) process.env.SUPABASE_URL = prevUrl;
    if (prevAnon !== undefined) process.env.SUPABASE_ANON_KEY = prevAnon;
    if (prevPubUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevPubUrl;
    if (prevPubAnon === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevPubAnon;
  }
});

test("authHandler login sets HttpOnly cookies and returns /dashboard redirect", withSupabaseEnv(async () => {
  const prevFetch = global.fetch;
  global.fetch = async (url, init) => {
    assert.match(url, /\/auth\/v1\/token\?grant_type=password$/);
    const body = JSON.parse(init.body);
    assert.equal(body.email, "explorer@example.com");
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({
          access_token: "acc-123",
          refresh_token: "ref-456",
          expires_in: 3600,
          user: { id: "u1", email: "explorer@example.com", user_metadata: { full_name: "Asha" } }
        });
      }
    };
  };

  try {
    const res = createMockRes();
    await authHandler({
      method: "POST",
      url: "/api/auth/login",
      headers: { host: "127.0.0.1:3000" },
      body: { email: "Explorer@example.com", password: "secret-password" }
    }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.authenticated, true);
    assert.equal(res.body.redirectTo, "/dashboard");
    assert.equal(res.body.user.email, "explorer@example.com");
    const cookies = res.headers["Set-Cookie"];
    assert.ok(Array.isArray(cookies));
    assert.ok(cookies.some(c => c.includes("b360_access_token=acc-123") && c.includes("HttpOnly")));
    assert.ok(cookies.some(c => c.includes("b360_refresh_token=ref-456") && c.includes("HttpOnly")));
  } finally {
    global.fetch = prevFetch;
  }
}));

test("authHandler signup handles email confirmation and immediate session modes", withSupabaseEnv(async () => {
  const prevFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    status: 200,
    async text() {
      return JSON.stringify({ user: { id: "u2", email: "new@example.com" } });
    }
  });

  try {
    const res = createMockRes();
    await authHandler({
      method: "POST",
      url: "/api/auth/signup",
      headers: { host: "127.0.0.1:3000" },
      body: { email: "new@example.com", password: "password123", fullName: "New Explorer" }
    }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.authenticated, false);
    assert.equal(res.body.confirmationRequired, true);
  } finally {
    global.fetch = prevFetch;
  }
}));

test("authHandler session validates token and rotates expired tokens via refresh_token", withSupabaseEnv(async () => {
  const prevFetch = global.fetch;
  global.fetch = async (url) => {
    if (url.includes("/auth/v1/user")) {
      return { ok: false, status: 401, async text() { return JSON.stringify({ error: "expired" }); } };
    }
    if (url.includes("/auth/v1/token?grant_type=refresh_token")) {
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            access_token: "new-acc",
            refresh_token: "new-ref",
            expires_in: 3600,
            user: { id: "u1", email: "explorer@example.com" }
          });
        }
      };
    }
    throw new Error("Unexpected URL: " + url);
  };

  try {
    const res = createMockRes();
    await authHandler({
      method: "GET",
      url: "/api/auth/session",
      headers: { cookie: "b360_access_token=old-acc; b360_refresh_token=old-ref", host: "127.0.0.1:3000" }
    }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.authenticated, true);
    assert.ok(res.headers["Set-Cookie"].some(c => c.includes("b360_access_token=new-acc")));
  } finally {
    global.fetch = prevFetch;
  }
}));

test("authHandler forgot-password, reset-password, and logout flows work cleanly", withSupabaseEnv(async () => {
  const prevFetch = global.fetch;
  global.fetch = async (url) => {
    if (url.includes("/auth/v1/recover")) {
      return { ok: true, status: 200, async text() { return "{}"; } };
    }
    if (url.includes("/auth/v1/verify")) {
      return {
        ok: true,
        status: 200,
        async text() { return JSON.stringify({ access_token: "rec-acc", refresh_token: "rec-ref" }); }
      };
    }
    if (url.includes("/auth/v1/user")) {
      return { ok: true, status: 200, async text() { return JSON.stringify({ id: "u1" }); } };
    }
    if (url.includes("/auth/v1/logout")) {
      return { ok: true, status: 204, async text() { return ""; } };
    }
    throw new Error("Unexpected URL: " + url);
  };

  try {
    const resForgot = createMockRes();
    await authHandler({
      method: "POST",
      url: "/api/auth/forgot-password",
      headers: { host: "example.vercel.app", "x-forwarded-proto": "https" },
      body: { email: "explorer@example.com" }
    }, resForgot);
    assert.equal(resForgot.statusCode, 200);

    const resReset = createMockRes();
    await authHandler({
      method: "POST",
      url: "/api/auth/reset-password",
      headers: { host: "127.0.0.1:3000" },
      body: { newPassword: "new-strong-password", tokenHash: "tok-hash-123" }
    }, resReset);
    assert.equal(resReset.statusCode, 200);
    assert.equal(resReset.body.authenticated, true);

    const resLogout = createMockRes();
    await authHandler({
      method: "POST",
      url: "/api/auth/logout",
      headers: { cookie: "b360_access_token=rec-acc", host: "127.0.0.1:3000" },
      body: {}
    }, resLogout);
    assert.equal(resLogout.statusCode, 200);
    assert.ok(resLogout.headers["Set-Cookie"].every(c => c.includes("Max-Age=0")));
  } finally {
    global.fetch = prevFetch;
  }
}));

test("dashboardHandler redirects unauthenticated users to / and serves dashboard when authenticated", withSupabaseEnv(async () => {
  const prevFetch = global.fetch;
  global.fetch = mockAuthUserFetch(async () => ({ ok: false, status: 404, async text() { return "{}"; } }));

  try {
    const unauthRes = createMockRes();
    await dashboardHandler({ method: "GET", headers: {} }, unauthRes);
    assert.equal(unauthRes.statusCode, 302);
    assert.equal(unauthRes.headers.Location, "/");

    const authRes = createMockRes();
    await dashboardHandler({ method: "GET", headers: AUTH_HEADERS }, authRes);
    assert.equal(authRes.statusCode, 200);
    assert.match(authRes.rawBody, /Bengaluru 360 AI/);
    assert.match(authRes.rawBody, /logoutUser\(\)/);
  } finally {
    global.fetch = prevFetch;
  }
}));

test("agentHandler and mandiHandler reject unauthenticated requests with 401", withSupabaseEnv(async () => {
  const resAgent = createMockRes();
  await agentHandler({ method: "POST", headers: {}, body: { agent: "trip", question: "Plan" } }, resAgent);
  assert.equal(resAgent.statusCode, 401);
  assert.equal(resAgent.body.unauthenticated, true);

  const resMandi = createMockRes();
  await mandiHandler({ method: "GET", headers: {}, query: {} }, resMandi);
  assert.equal(resMandi.statusCode, 401);
  assert.equal(resMandi.body.unauthenticated, true);
}));

// =========================================================
// Agent & Mandi Functional Tests (Authenticated)
// =========================================================
test("agentHandler rejects non-POST requests", async () => {
  const res = createMockRes();
  await agentHandler({ method: "GET" }, res);
  assert.equal(res.statusCode, 405);
});

test("agentHandler reports missing GEMINI_API_KEY cleanly", withSupabaseEnv(async () => {
  const prev = process.env.GEMINI_API_KEY;
  const prevFetch = global.fetch;
  delete process.env.GEMINI_API_KEY;
  global.fetch = mockAuthUserFetch(async () => { throw new Error("unexpected"); });

  try {
    const res = createMockRes();
    await agentHandler({ method: "POST", headers: AUTH_HEADERS, body: { agent: "trip", question: "1 day plan" } }, res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.missingConfig, true);
  } finally {
    global.fetch = prevFetch;
    if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
  }
}));

test("agentHandler validates agent and question", withSupabaseEnv(async () => {
  const prev = process.env.GEMINI_API_KEY;
  const prevFetch = global.fetch;
  process.env.GEMINI_API_KEY = "test-key-placeholder";
  global.fetch = mockAuthUserFetch(async () => { throw new Error("unexpected"); });

  try {
    const res = createMockRes();
    await agentHandler({ method: "POST", headers: AUTH_HEADERS, body: { agent: "invalid", question: "hi" } }, res);
    assert.equal(res.statusCode, 400);
  } finally {
    global.fetch = prevFetch;
    if (prev === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prev;
  }
}));

test("agentHandler uses fast gemini-3.5-flash-lite with minimal thinking and parses Trip stops", withSupabaseEnv(async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevFetch = global.fetch;
  process.env.GEMINI_API_KEY = "test-key-placeholder";

  let capturedUrl = "";
  let capturedHeaders = {};
  let capturedBody = null;

  global.fetch = mockAuthUserFetch(async (url, init) => {
    capturedUrl = url;
    capturedHeaders = init.headers;
    capturedBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({
          candidates: [{
            finishReason: "STOP",
            content: {
              parts: [{
                text: "## Day 1\n- Visit **Cubbon Park**\n<!--STOPS_JSON:[{\"name\":\"Cubbon Park\",\"day\":1,\"note\":\"Morning walk\"}]-->"
              }]
            }
          }]
        });
      }
    };
  });

  try {
    const res = createMockRes();
    await agentHandler({
      method: "POST",
      headers: AUTH_HEADERS,
      body: {
        agent: "trip",
        question: "Plan a 1 day trip",
        options: {
          duration: "1 Day",
          budget: "Budget",
          dietary: "Vegan",
          accessibility: "Step-free / Wheelchair-accessible focus",
          language: "fr"
        }
      }
    }, res);

    assert.equal(res.statusCode, 200);
    assert.match(capturedUrl, /models\/gemini-3\.5-flash-lite:generateContent$/);
    assert.equal(capturedUrl.includes("test-key-placeholder"), false);
    assert.equal(capturedHeaders["x-goog-api-key"], "test-key-placeholder");
    assert.equal(capturedBody.generationConfig.maxOutputTokens, 1600);
    assert.equal(capturedBody.generationConfig.temperature, undefined);
    assert.deepEqual(capturedBody.generationConfig.thinkingConfig, { thinkingLevel: "minimal" });
    const promptSent = capturedBody.contents[0].parts[0].text;
    assert.match(promptSent, /Dietary preference: Vegan/);
    assert.match(promptSent, /Accessibility \/ pace: Step-free/);
    assert.match(promptSent, /Response language: French/);
    assert.equal(res.body.modelUsed, "gemini-3.5-flash-lite");
    assert.equal(res.body.stops.length, 1);
    assert.equal(res.body.stops[0].name, "Cubbon Park");
    assert.equal(res.body.answer.includes("STOPS_JSON"), false);
  } finally {
    global.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
}));

test("agentHandler falls back on timeout errors and parses Hotel comparisons", withSupabaseEnv(async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevFetch = global.fetch;
  process.env.GEMINI_API_KEY = "test-key-placeholder";

  const modelsCalled = [];
  global.fetch = mockAuthUserFetch(async (url) => {
    modelsCalled.push(url);
    if (url.includes("gemini-3.5-flash-lite")) {
      const err = new Error("The operation timed out");
      err.name = "TimeoutError";
      throw err;
    }
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({
          candidates: [{
            finishReason: "STOP",
            content: {
              parts: [{
                text: "## Indiranagar Stays\n<!--HOTELS_JSON:[{\"name\":\"Zostel Indiranagar\",\"type\":\"Hostel\",\"neighbourhood\":\"Indiranagar\",\"estimatedRange\":\"~₹900–₹1,500/night (est.)\",\"ratingNote\":\"Verify live rating\",\"bestFor\":\"Solo travellers\"}]-->"
              }]
            }
          }]
        });
      }
    };
  });

  try {
    const res = createMockRes();
    await agentHandler({
      method: "POST",
      headers: AUTH_HEADERS,
      body: { agent: "hotel", question: "Hostels in Indiranagar" }
    }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(modelsCalled.length, 2);
    assert.match(modelsCalled[0], /gemini-3\.5-flash-lite/);
    assert.match(modelsCalled[1], /gemini-3\.8-flash/);
    assert.equal(res.body.modelUsed, "gemini-3.8-flash");
    assert.equal(res.body.comparisons.length, 1);
    assert.equal(res.body.comparisons[0].name, "Zostel Indiranagar");
  } finally {
    global.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
}));

test("agentHandler returns 504 when all models time out", withSupabaseEnv(async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevFetch = global.fetch;
  process.env.GEMINI_API_KEY = "test-key-placeholder";

  const modelsCalled = [];
  global.fetch = mockAuthUserFetch(async (url) => {
    modelsCalled.push(url);
    const err = new Error("Timed out");
    err.name = "TimeoutError";
    throw err;
  });

  try {
    const res = createMockRes();
    await agentHandler({
      method: "POST",
      headers: AUTH_HEADERS,
      body: { agent: "trip", question: "Plan 3 days in Bengaluru" }
    }, res);

    assert.equal(res.statusCode, 504);
    assert.equal(modelsCalled.length, 3);
    assert.match(res.body.error, /timed out/i);
  } finally {
    global.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
}));

test("agentHandler fails fast on 403 permission error without retrying fallback models", withSupabaseEnv(async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevFetch = global.fetch;
  process.env.GEMINI_API_KEY = "test-key-placeholder";

  let callCount = 0;
  global.fetch = mockAuthUserFetch(async () => {
    callCount++;
    return {
      ok: false,
      status: 403,
      async text() {
        return JSON.stringify({ error: { message: "API key not valid" } });
      }
    };
  });

  try {
    const res = createMockRes();
    await agentHandler({
      method: "POST",
      headers: AUTH_HEADERS,
      body: { agent: "trip", question: "Plan 1 day" }
    }, res);

    assert.equal(res.statusCode, 502);
    assert.equal(callCount, 1);
    assert.match(res.body.error, /permission denied/i);
  } finally {
    global.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
}));

test("mandiHandler reports missing configuration cleanly", withSupabaseEnv(async () => {
  const prevKey = process.env.DATA_GOV_KEY;
  const prevId = process.env.MANDI_RESOURCE_ID;
  const prevFetch = global.fetch;
  delete process.env.DATA_GOV_KEY;
  delete process.env.MANDI_RESOURCE_ID;
  global.fetch = mockAuthUserFetch(async () => { throw new Error("unexpected"); });

  try {
    const res = createMockRes();
    await mandiHandler({ method: "GET", headers: AUTH_HEADERS, query: {} }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.isLive, false);
    assert.equal(res.body.missingConfig, true);
  } finally {
    global.fetch = prevFetch;
    if (prevKey !== undefined) process.env.DATA_GOV_KEY = prevKey;
    if (prevId !== undefined) process.env.MANDI_RESOURCE_ID = prevId;
  }
}));

test("mandiHandler forwards filters, enriches freshness and computes market comparison summary", withSupabaseEnv(async () => {
  const prevKey = process.env.DATA_GOV_KEY;
  const prevId = process.env.MANDI_RESOURCE_ID;
  const prevFetch = global.fetch;

  process.env.DATA_GOV_KEY = "test-gov-key";
  process.env.MANDI_RESOURCE_ID = "9ef84268-d588-465a-a308-a864a43d0070";

  let requestedUrl = "";
  global.fetch = mockAuthUserFetch(async (url) => {
    requestedUrl = url;
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({
          total: 2,
          records: [
            {
              state: "Karnataka",
              district: "Bangalore",
              market: "Binny Mill (F&V), Bangalore",
              commodity: "Tomato",
              variety: "Local",
              grade: "FAQ",
              arrival_date: formatDmy(0),
              min_price: "1200",
              max_price: "1800",
              modal_price: "1500"
            },
            {
              state: "Karnataka",
              district: "Kolar",
              market: "Kolar",
              commodity: "Tomato",
              variety: "Hybrid",
              grade: "FAQ",
              arrival_date: formatDmy(6),
              min_price: "1000",
              max_price: "1400",
              modal_price: "1200"
            }
          ]
        });
      }
    };
  });

  try {
    const res = createMockRes();
    await mandiHandler({
      method: "GET",
      headers: AUTH_HEADERS,
      query: { commodity: "Tomato", state: "Karnataka", limit: "25" }
    }, res);

    assert.equal(res.statusCode, 200);
    assert.match(requestedUrl, /filters%5Bcommodity%5D=Tomato/);
    assert.match(requestedUrl, /filters%5Bstate%5D=Karnataka/);
    assert.equal(res.body.isLive, true);
    assert.equal(res.body.records.length, 2);
    assert.equal(res.body.records[0].freshness, "recent");
    assert.equal(res.body.records[1].freshness, "outdated");
    assert.equal(res.body.summary.lowestMarket.market, "Kolar");
    assert.equal(res.body.summary.highestMarket.market, "Binny Mill (F&V), Bangalore");
    assert.equal(res.body.summary.averageModalPrice, 1350);
  } finally {
    global.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.DATA_GOV_KEY;
    else process.env.DATA_GOV_KEY = prevKey;
    if (prevId === undefined) delete process.env.MANDI_RESOURCE_ID;
    else process.env.MANDI_RESOURCE_ID = prevId;
  }
}));

test("dev-server serves auth & static assets, protects /views/, and redirects unauthenticated /dashboard", async () => {
  const { server } = require("../dev-server");
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const paths = [
      "/",
      "/auth.js",
      "/styles.css",
      "/app.js",
      "/data/bengaluru.js",
      "/assets/hero-bengaluru.jpg",
      "/assets/dest-lalbagh.jpg",
      "/assets/dest-indiranagar.jpg",
      "/assets/dest-palace.jpg"
    ];
    for (const p of paths) {
      const resp = await fetch(baseUrl + p);
      assert.equal(resp.status, 200, `Expected 200 for ${p}`);
    }
    const blockedApi = await fetch(baseUrl + "/api/agent.js");
    assert.equal(blockedApi.status, 403);
    const blockedViews = await fetch(baseUrl + "/views/dashboard.html");
    assert.equal(blockedViews.status, 403);

    const unauthDash = await fetch(baseUrl + "/dashboard", { redirect: "manual" });
    assert.equal(unauthDash.status, 302);
    assert.equal(unauthDash.headers.get("location"), "/");
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  }
});

test("agentHandler handles Buffer bodies and trims whitespace in GEMINI_API_KEY", withSupabaseEnv(async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevFetch = global.fetch;
  process.env.GEMINI_API_KEY = "  trimmed-key-placeholder \n";

  let sentKey = "";
  global.fetch = mockAuthUserFetch(async (_url, init) => {
    sentKey = init.headers["x-goog-api-key"];
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({
          candidates: [{ finishReason: "STOP", content: { parts: [{ text: "Ok" }] } }]
        });
      }
    };
  });

  try {
    const res = createMockRes();
    const rawBuf = Buffer.from(JSON.stringify({ agent: "trip", question: "Cubbon Park" }), "utf8");
    await agentHandler({ method: "POST", headers: AUTH_HEADERS, body: rawBuf }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(sentKey, "trimmed-key-placeholder");
  } finally {
    global.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
}));

test("mandiHandler trims env vars and handles HTTP 403 HTML/WAF and ECONNREFUSED cleanly", withSupabaseEnv(async () => {
  const prevKey = process.env.DATA_GOV_KEY;
  const prevId = process.env.MANDI_RESOURCE_ID;
  const prevFetch = global.fetch;
  process.env.DATA_GOV_KEY = " secret-gov-key-999 \n";
  process.env.MANDI_RESOURCE_ID = " 9ef84268-d588-465a-a308-a864a43d0070 ";

  try {
    // 403 non-JSON HTML WAF block
    global.fetch = mockAuthUserFetch(async () => ({
      ok: false,
      status: 403,
      headers: { get: () => "text/html; charset=utf-8" },
      async text() { return "<html><title>Access Denied</title><body>Forbidden api-key=secret-gov-key-999</body></html>"; }
    }));
    const res403Html = createMockRes();
    await mandiHandler({ method: "GET", headers: AUTH_HEADERS, query: {} }, res403Html);
    assert.equal(res403Html.statusCode, 502);
    assert.equal(res403Html.body.isLive, false);
    assert.match(res403Html.body.error, /HTTP 403/);
    assert.equal(JSON.stringify(res403Html.body).includes("secret-gov-key-999"), false);

    // ECONNREFUSED
    global.fetch = mockAuthUserFetch(async () => {
      const err = new TypeError("fetch failed");
      err.cause = { code: "ECONNREFUSED" };
      throw err;
    });
    const resConn = createMockRes();
    await mandiHandler({ method: "GET", headers: AUTH_HEADERS, query: {} }, resConn);
    assert.equal(resConn.statusCode, 502);
    assert.match(resConn.body.error, /ECONNREFUSED/);
  } finally {
    global.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.DATA_GOV_KEY;
    else process.env.DATA_GOV_KEY = prevKey;
    if (prevId === undefined) delete process.env.MANDI_RESOURCE_ID;
    else process.env.MANDI_RESOURCE_ID = prevId;
  }
}));
