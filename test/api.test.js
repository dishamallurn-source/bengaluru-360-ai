const test = require("node:test");
const assert = require("node:assert/strict");

const agentHandler = require("../api/agent");
const mandiHandler = require("../api/mandi");

function createMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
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

test("agentHandler rejects non-POST requests", async () => {
  const res = createMockRes();
  await agentHandler({ method: "GET" }, res);
  assert.equal(res.statusCode, 405);
});

test("agentHandler reports missing GEMINI_API_KEY cleanly", async () => {
  const prev = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  const res = createMockRes();
  await agentHandler({ method: "POST", body: { agent: "trip", question: "1 day plan" } }, res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.missingConfig, true);
  if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
});

test("agentHandler validates agent and question", async () => {
  const prev = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "test-key-placeholder";
  const res = createMockRes();
  await agentHandler({ method: "POST", body: { agent: "invalid", question: "hi" } }, res);
  assert.equal(res.statusCode, 400);
  if (prev === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = prev;
});

test("agentHandler uses fast gemini-3.5-flash-lite with minimal thinking and parses Trip stops", async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevFetch = global.fetch;
  process.env.GEMINI_API_KEY = "test-key-placeholder";

  let capturedUrl = "";
  let capturedHeaders = {};
  let capturedBody = null;

  global.fetch = async (url, init) => {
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
  };

  try {
    const res = createMockRes();
    await agentHandler({
      method: "POST",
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
});

test("agentHandler falls back on timeout errors and parses Hotel comparisons", async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevFetch = global.fetch;
  process.env.GEMINI_API_KEY = "test-key-placeholder";

  const modelsCalled = [];
  global.fetch = async (url) => {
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
  };

  try {
    const res = createMockRes();
    await agentHandler({
      method: "POST",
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
});

test("agentHandler returns 504 when all models time out", async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevFetch = global.fetch;
  process.env.GEMINI_API_KEY = "test-key-placeholder";

  const modelsCalled = [];
  global.fetch = async (url) => {
    modelsCalled.push(url);
    const err = new Error("Timed out");
    err.name = "TimeoutError";
    throw err;
  };

  try {
    const res = createMockRes();
    await agentHandler({
      method: "POST",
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
});

test("agentHandler fails fast on 403 permission error without retrying fallback models", async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevFetch = global.fetch;
  process.env.GEMINI_API_KEY = "test-key-placeholder";

  let callCount = 0;
  global.fetch = async () => {
    callCount++;
    return {
      ok: false,
      status: 403,
      async text() {
        return JSON.stringify({ error: { message: "API key not valid" } });
      }
    };
  };

  try {
    const res = createMockRes();
    await agentHandler({
      method: "POST",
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
});

test("mandiHandler reports missing configuration cleanly", async () => {
  const prevKey = process.env.DATA_GOV_KEY;
  const prevId = process.env.MANDI_RESOURCE_ID;
  delete process.env.DATA_GOV_KEY;
  delete process.env.MANDI_RESOURCE_ID;

  const res = createMockRes();
  await mandiHandler({ method: "GET", query: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.isLive, false);
  assert.equal(res.body.missingConfig, true);

  if (prevKey !== undefined) process.env.DATA_GOV_KEY = prevKey;
  if (prevId !== undefined) process.env.MANDI_RESOURCE_ID = prevId;
});

test("mandiHandler forwards filters, enriches freshness and computes market comparison summary", async () => {
  const prevKey = process.env.DATA_GOV_KEY;
  const prevId = process.env.MANDI_RESOURCE_ID;
  const prevFetch = global.fetch;

  process.env.DATA_GOV_KEY = "test-gov-key";
  process.env.MANDI_RESOURCE_ID = "9ef84268-d588-465a-a308-a864a43d0070";

  let requestedUrl = "";
  global.fetch = async (url) => {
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
  };

  try {
    const res = createMockRes();
    await mandiHandler({
      method: "GET",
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
});

test("dev-server serves static UI assets and blocks api source reads", async () => {
  const { server } = require("../dev-server");
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const paths = [
      "/",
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
    const blocked = await fetch(baseUrl + "/api/agent.js");
    assert.equal(blocked.status, 403);
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  }
});

test("agentHandler handles Buffer bodies and trims whitespace in GEMINI_API_KEY", async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevFetch = global.fetch;
  process.env.GEMINI_API_KEY = "  trimmed-key-placeholder \n";

  let sentKey = "";
  global.fetch = async (_url, init) => {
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
  };

  try {
    const res = createMockRes();
    const rawBuf = Buffer.from(JSON.stringify({ agent: "trip", question: "Cubbon Park" }), "utf8");
    await agentHandler({ method: "POST", body: rawBuf }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(sentKey, "trimmed-key-placeholder");
  } finally {
    global.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
});

test("mandiHandler trims env vars and handles array query parameters safely", async () => {
  const prevKey = process.env.DATA_GOV_KEY;
  const prevId = process.env.MANDI_RESOURCE_ID;
  const prevFetch = global.fetch;
  process.env.DATA_GOV_KEY = " gov-key-trimmed \n";
  process.env.MANDI_RESOURCE_ID = " 9ef84268-d588-465a-a308-a864a43d0070 ";

  const requestedUrls = [];
  global.fetch = async (url) => {
    requestedUrls.push(url);
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({
          total: 1,
          records: [{ commodity: "Tomato", state: "Karnataka", market: "Kolar", arrival_date: formatDmy(0), modal_price: "1200" }]
        });
      }
    };
  };

  try {
    const res = createMockRes();
    await mandiHandler({
      method: "GET",
      query: { commodity: ["Tomato", "Onion"], state: ["Karnataka"] }
    }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(requestedUrls.length, 1);
    assert.match(requestedUrls[0], /^https:\/\/api\.data\.gov\.in\/resource\/9ef84268-d588-465a-a308-a864a43d0070\?/);
    assert.match(requestedUrls[0], /api-key=gov-key-trimmed/);
    assert.match(requestedUrls[0], /filters%5Bcommodity%5D=Tomato/);
  } finally {
    global.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.DATA_GOV_KEY;
    else process.env.DATA_GOV_KEY = prevKey;
    if (prevId === undefined) delete process.env.MANDI_RESOURCE_ID;
    else process.env.MANDI_RESOURCE_ID = prevId;
  }
});

test("mandiHandler broadens search with state filter for Bengaluru substring matching", async () => {
  const prevKey = process.env.DATA_GOV_KEY;
  const prevId = process.env.MANDI_RESOURCE_ID;
  const prevFetch = global.fetch;
  process.env.DATA_GOV_KEY = "test-gov-key";
  process.env.MANDI_RESOURCE_ID = "9ef84268-d588-465a-a308-a864a43d0070";

  const urlsTried = [];
  global.fetch = async (url) => {
    urlsTried.push(url);
    if (urlsTried.length === 1) {
      return {
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        async text() { return JSON.stringify({ total: 0, records: [] }); }
      };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      async text() {
        return JSON.stringify({
          total: 2,
          records: [
            { commodity: "Onion", state: "Karnataka", market: "Bengaluru APMC", district: "Bengaluru", arrival_date: formatDmy(0), modal_price: "2200" },
            { commodity: "Onion", state: "Karnataka", market: "Kolar APMC", district: "Kolar", arrival_date: formatDmy(0), modal_price: "1900" }
          ]
        });
      }
    };
  };

  try {
    const res = createMockRes();
    await mandiHandler({ method: "GET", query: { state: "Karnataka", market: "Bengaluru" } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(urlsTried.length, 2);
    assert.match(urlsTried[0], /^https:\/\/api\.data\.gov\.in\/resource\//);
    assert.match(urlsTried[1], /filters%5Bstate%5D=Karnataka/);
    assert.match(urlsTried[1], /limit=500/);
    assert.equal(res.body.isLive, true);
    assert.equal(res.body.usedFallbackSearch, true);
    assert.equal(res.body.records.length, 1);
    assert.equal(res.body.records[0].market, "Bengaluru APMC");
  } finally {
    global.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.DATA_GOV_KEY;
    else process.env.DATA_GOV_KEY = prevKey;
    if (prevId === undefined) delete process.env.MANDI_RESOURCE_ID;
    else process.env.MANDI_RESOURCE_ID = prevId;
  }
});

test("mandiHandler returns clear 502 error on ECONNREFUSED without exposing keys", async () => {
  const prevKey = process.env.DATA_GOV_KEY;
  const prevId = process.env.MANDI_RESOURCE_ID;
  const prevFetch = global.fetch;
  process.env.DATA_GOV_KEY = "secret-gov-key-999";
  process.env.MANDI_RESOURCE_ID = "9ef84268-d588-465a-a308-a864a43d0070";

  global.fetch = async () => {
    const err = new TypeError("fetch failed");
    err.cause = { code: "ECONNREFUSED" };
    throw err;
  };

  try {
    const res = createMockRes();
    await mandiHandler({ method: "GET", query: {} }, res);
    assert.equal(res.statusCode, 502);
    assert.equal(res.body.isLive, false);
    assert.deepEqual(res.body.records, []);
    assert.match(res.body.error, /ECONNREFUSED/);
    assert.equal(JSON.stringify(res.body).includes("secret-gov-key-999"), false);
  } finally {
    global.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.DATA_GOV_KEY;
    else process.env.DATA_GOV_KEY = prevKey;
    if (prevId === undefined) delete process.env.MANDI_RESOURCE_ID;
    else process.env.MANDI_RESOURCE_ID = prevId;
  }
});

test("mandiHandler handles HTTP 403 HTML/WAF blocks, 403/401 JSON auth errors, 404, 429, and 200 non-JSON safely", async () => {
  const prevKey = process.env.DATA_GOV_KEY;
  const prevId = process.env.MANDI_RESOURCE_ID;
  const prevFetch = global.fetch;
  process.env.DATA_GOV_KEY = "secret-gov-key-999";
  process.env.MANDI_RESOURCE_ID = "9ef84268-d588-465a-a308-a864a43d0070";

  try {
    // 403 non-JSON HTML WAF block
    global.fetch = async () => ({
      ok: false,
      status: 403,
      headers: { get: () => "text/html; charset=utf-8" },
      async text() { return "<html><title>Access Denied</title><body>Forbidden api-key=secret-gov-key-999</body></html>"; }
    });
    const res403Html = createMockRes();
    await mandiHandler({ method: "GET", query: {} }, res403Html);
    assert.equal(res403Html.statusCode, 502);
    assert.equal(res403Html.body.isLive, false);
    assert.match(res403Html.body.error, /HTTP 403/);
    assert.match(res403Html.body.error, /text\/html/);
    assert.equal(JSON.stringify(res403Html.body).includes("secret-gov-key-999"), false);

    // 403 JSON auth error
    global.fetch = async () => ({
      ok: false,
      status: 403,
      headers: { get: () => "application/json" },
      async text() { return JSON.stringify({ error: "Invalid API key" }); }
    });
    const res403Json = createMockRes();
    await mandiHandler({ method: "GET", query: {} }, res403Json);
    assert.equal(res403Json.statusCode, 502);
    assert.match(res403Json.body.error, /rejected authentication/i);

    // 401 unauthorized
    global.fetch = async () => ({
      ok: false,
      status: 401,
      headers: { get: () => "application/json" },
      async text() { return JSON.stringify({ error: "Unauthorized" }); }
    });
    const res401 = createMockRes();
    await mandiHandler({ method: "GET", query: {} }, res401);
    assert.equal(res401.statusCode, 502);
    assert.match(res401.body.error, /rejected authentication/i);

    // 404 resource does not exist
    global.fetch = async () => ({
      ok: false,
      status: 404,
      headers: { get: () => "application/json" },
      async text() { return JSON.stringify({ error: "The API for this resource does not exist." }); }
    });
    const res404 = createMockRes();
    await mandiHandler({ method: "GET", query: {} }, res404);
    assert.equal(res404.statusCode, 404);
    assert.equal(res404.body.isLive, false);
    assert.match(res404.body.error, /unavailable or does not exist/i);

    // 429 rate limit
    global.fetch = async () => ({
      ok: false,
      status: 429,
      headers: { get: () => "application/json" },
      async text() { return JSON.stringify({ message: "Too many requests" }); }
    });
    const res429 = createMockRes();
    await mandiHandler({ method: "GET", query: {} }, res429);
    assert.equal(res429.statusCode, 429);
    assert.match(res429.body.error, /rate limit/i);

    // 200 Invalid non-JSON HTML error page
    global.fetch = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "text/html" },
      async text() { return "<html><body>Gateway HTML</body></html>"; }
    });
    const resHtml = createMockRes();
    await mandiHandler({ method: "GET", query: {} }, resHtml);
    assert.equal(resHtml.statusCode, 502);
    assert.equal(resHtml.body.isLive, false);
    assert.match(resHtml.body.error, /non-JSON/i);
  } finally {
    global.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.DATA_GOV_KEY;
    else process.env.DATA_GOV_KEY = prevKey;
    if (prevId === undefined) delete process.env.MANDI_RESOURCE_ID;
    else process.env.MANDI_RESOURCE_ID = prevId;
  }
});
