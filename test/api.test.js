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

test("agentHandler uses gemini-3.8-flash with thinkingConfig and parses Trip stops", async () => {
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
        options: { duration: "1 Day", budget: "Budget" }
      }
    }, res);

    assert.equal(res.statusCode, 200);
    assert.match(capturedUrl, /models\/gemini-3\.8-flash:generateContent$/);
    assert.equal(capturedUrl.includes("test-key-placeholder"), false);
    assert.equal(capturedHeaders["x-goog-api-key"], "test-key-placeholder");
    assert.equal(capturedBody.generationConfig.maxOutputTokens, 4096);
    assert.deepEqual(capturedBody.generationConfig.thinkingConfig, { thinkingLevel: "low" });
    assert.equal(res.body.modelUsed, "gemini-3.8-flash");
    assert.equal(res.body.stops.length, 1);
    assert.equal(res.body.stops[0].name, "Cubbon Park");
    assert.equal(res.body.answer.includes("STOPS_JSON"), false);
  } finally {
    global.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
});

test("agentHandler falls back on 404 and parses Hotel comparisons", async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevFetch = global.fetch;
  process.env.GEMINI_API_KEY = "test-key-placeholder";

  const modelsCalled = [];
  global.fetch = async (url) => {
    modelsCalled.push(url);
    if (url.includes("gemini-3.8-flash")) {
      return {
        ok: false,
        status: 404,
        async text() {
          return JSON.stringify({ error: { message: "Model not found" } });
        }
      };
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
    assert.equal(res.body.modelUsed, "gemini-4-hydrogen");
    assert.equal(res.body.comparisons.length, 1);
    assert.equal(res.body.comparisons[0].name, "Zostel Indiranagar");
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
