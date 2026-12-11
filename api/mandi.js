const { requireAuth } = require("./_lib/auth");

const PRIMARY_BASE_URL = (process.env.DATA_GOV_BASE_URL || "https://api.data.gov.in/resource").replace(/\/+$/, "");
const REQUEST_TIMEOUT_MS = 12000;
const DEFAULT_UNIT = "₹ per Quintal (100 kg)";

function cleanFilterValue(value) {
  const str = Array.isArray(value) ? value[0] : value;
  if (typeof str !== "string") return "";
  return str.trim().slice(0, 80);
}

function parseNumber(val) {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(String(val).replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : null;
}

function parseArrivalDate(dateStr) {
  if (!dateStr || typeof dateStr !== "string") return null;
  const trimmed = dateStr.trim();

  // DD/MM/YYYY or DD-MM-YYYY (common in Agmarknet / data.gov.in)
  const dmy = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]) - 1;
    const year = Number(dmy[3]);
    const dt = new Date(Date.UTC(year, month, day));
    return Number.isNaN(dt.getTime()) ? null : dt;
  }

  // YYYY-MM-DD
  const ymd = trimmed.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
  if (ymd) {
    const year = Number(ymd[1]);
    const month = Number(ymd[2]) - 1;
    const day = Number(ymd[3]);
    const dt = new Date(Date.UTC(year, month, day));
    return Number.isNaN(dt.getTime()) ? null : dt;
  }

  const fallback = new Date(trimmed);
  return Number.isNaN(fallback.getTime()) ? null : fallback;
}

function enrichRecord(record) {
  const arrivalDate = record.arrival_date || record.date || record.reported_date || "";
  const parsedDate = parseArrivalDate(arrivalDate);
  let ageDays = null;
  let freshness = "unknown";

  if (parsedDate) {
    const now = new Date();
    const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    ageDays = Math.max(0, Math.round((todayUtc - parsedDate.getTime()) / (1000 * 60 * 60 * 24)));
    freshness = ageDays <= 3 ? "recent" : "outdated";
  }

  return {
    ...record,
    min_price_num: parseNumber(record.min_price),
    max_price_num: parseNumber(record.max_price),
    modal_price_num: parseNumber(record.modal_price),
    price_unit: record.unit || DEFAULT_UNIT,
    arrival_date_raw: arrivalDate,
    age_days: ageDays,
    freshness
  };
}

function summarizeMarkets(records) {
  const dated = records.filter(r => r.age_days !== null);
  const outdatedCount = records.filter(r => r.freshness === "outdated").length;
  const recentCount = records.filter(r => r.freshness === "recent").length;

  const validModal = records.filter(r => r.modal_price_num !== null && r.modal_price_num > 0);
  if (!validModal.length) {
    return {
      recordCount: records.length,
      recentCount,
      outdatedCount,
      hasPriceStats: false
    };
  }

  let lowest = validModal[0];
  let highest = validModal[0];
  let sum = 0;

  for (const r of validModal) {
    if (r.modal_price_num < lowest.modal_price_num) lowest = r;
    if (r.modal_price_num > highest.modal_price_num) highest = r;
    sum += r.modal_price_num;
  }

  const dates = dated.map(r => r.arrival_date_raw).filter(Boolean);

  return {
    recordCount: records.length,
    recentCount,
    outdatedCount,
    hasPriceStats: true,
    averageModalPrice: Math.round(sum / validModal.length),
    lowestMarket: {
      market: lowest.market || lowest.district || "Unknown",
      state: lowest.state || "",
      commodity: lowest.commodity || "",
      modal_price: lowest.modal_price_num,
      arrival_date: lowest.arrival_date_raw
    },
    highestMarket: {
      market: highest.market || highest.district || "Unknown",
      state: highest.state || "",
      commodity: highest.commodity || "",
      modal_price: highest.modal_price_num,
      arrival_date: highest.arrival_date_raw
    },
    sampleDates: Array.from(new Set(dates)).slice(0, 5)
  };
}

function isTimeoutError(error) {
  return error?.name === "TimeoutError" || error?.name === "AbortError";
}

function sanitizeExcerpt(rawText) {
  if (!rawText || typeof rawText !== "string") return "";
  return rawText
    .replace(/<[^>]*>/g, " ")
    .replace(/(api[-_]?key|token|cookie|authorization|secret)\s*[:=]\s*[^\s&;,"']+/gi, "$1=[REDACTED]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
}

function classifyUpstreamFailure(status, data, parseFailed, contentType) {
  const rawMsg = String(data?.message || data?.error || "").trim();
  const lower = rawMsg.toLowerCase();

  if (status === 429 || lower.includes("rate limit") || lower.includes("too many requests")) {
    return {
      httpStatus: 429,
      message: "Government dataset rate limit reached (data.gov.in). Please wait a moment and try again."
    };
  }

  if (status === 404 || lower.includes("does not exist") || lower.includes("not found")) {
    return {
      httpStatus: 404,
      message: "The requested government dataset resource is unavailable or does not exist on data.gov.in."
    };
  }

  if (status === 401 || status === 403) {
    if (parseFailed) {
      return {
        httpStatus: 502,
        message: `Government dataset access was blocked (HTTP ${status}, ${contentType || "non-JSON"}). Verify DATA_GOV_KEY and whether the host restricts cloud IPs.`
      };
    }
    return {
      httpStatus: 502,
      message: `Government dataset rejected authentication (${rawMsg || `HTTP ${status}`}). Check DATA_GOV_KEY in server environment variables.`
    };
  }

  if (status === 400 || lower.includes("authorization") || lower.includes("api key") || lower.includes("invalid key")) {
    return {
      httpStatus: 502,
      message: `Government dataset rejected the request (${rawMsg || `HTTP ${status}`}). Check DATA_GOV_KEY and MANDI_RESOURCE_ID.`
    };
  }

  if (parseFailed) {
    return {
      httpStatus: 502,
      message: `Government dataset returned an invalid non-JSON response (HTTP ${status}, ${contentType || "unknown"}).`
    };
  }

  if (status >= 500 || data?.status === "error") {
    return {
      httpStatus: 502,
      message: rawMsg
        ? `Government dataset server error (${status}): ${rawMsg}`
        : `Government dataset request failed (HTTP ${status}).`
    };
  }

  if (!data || typeof data !== "object" || (data.records !== undefined && !Array.isArray(data.records))) {
    return {
      httpStatus: 502,
      message: "Government dataset returned an unexpected payload format."
    };
  }

  return null;
}

async function fetchFromOfficialEndpoint(resourceId, apiKey, params) {
  const url = new URL(`${PRIMARY_BASE_URL}/${encodeURIComponent(resourceId)}`);
  url.searchParams.set("api-key", apiKey);
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", String(params.limit));
  url.searchParams.set("offset", String(params.offset));

  if (params.commodity) url.searchParams.set("filters[commodity]", params.commodity);
  if (params.state) url.searchParams.set("filters[state]", params.state);
  if (params.market) url.searchParams.set("filters[market]", params.market);
  if (params.district) url.searchParams.set("filters[district]", params.district);

  try {
    const response = await fetch(url.toString(), {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });

    const contentType = response.headers?.get?.("content-type") || "unknown";
    const rawText = await response.text();
    let data = null;
    let parseFailed = false;

    if (rawText) {
      try {
        data = JSON.parse(rawText);
      } catch {
        parseFailed = true;
      }
    } else {
      parseFailed = true;
    }

    const failure = classifyUpstreamFailure(response.status, data, parseFailed, contentType);
    if (!failure) {
      return { ok: true, data };
    }

    const excerpt = parseFailed ? sanitizeExcerpt(rawText) : "";
    console.error(
      `Mandi API error (${PRIMARY_BASE_URL}, HTTP ${response.status}, content-type=${contentType}):`,
      failure.message,
      excerpt ? `excerpt="${excerpt}"` : ""
    );

    return { ok: false, failure };
  } catch (error) {
    const code = error?.cause?.code || error?.code || error?.name || "FETCH_ERROR";
    console.error(`Mandi network error (${PRIMARY_BASE_URL}):`, code);

    if (isTimeoutError(error)) {
      return {
        ok: false,
        failure: {
          httpStatus: 504,
          message: "Government dataset (api.data.gov.in) timed out before responding. Please retry in a moment."
        }
      };
    }

    return {
      ok: false,
      failure: {
        httpStatus: 502,
        message: `Could not connect to official government API (${code}). This can occur if api.data.gov.in refuses connections from non-Indian or cloud IPs.`
      }
    };
  }
}

function matchesSubstring(recordValue, filterValue) {
  if (!filterValue) return true;
  return String(recordValue || "").toLowerCase().includes(filterValue.toLowerCase());
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed. Use GET." });
  }

  const session = await requireAuth(req, res);
  if (!session) return;

  const apiKey = (process.env.DATA_GOV_KEY || "").trim();
  const resourceId = (process.env.MANDI_RESOURCE_ID || "").trim();

  if (!apiKey || !resourceId) {
    const missing = [];
    if (!apiKey) missing.push("DATA_GOV_KEY");
    if (!resourceId) missing.push("MANDI_RESOURCE_ID");

    return res.status(200).json({
      isLive: false,
      missingConfig: true,
      missingVars: missing,
      records: [],
      unit: DEFAULT_UNIT,
      message: `Mandi integration is not configured on the server (missing ${missing.join(" and ")}).`
    });
  }

  const query = req.query || {};
  const commodity = cleanFilterValue(query.commodity);
  const state = cleanFilterValue(query.state);
  const market = cleanFilterValue(query.market);
  const district = cleanFilterValue(query.district);

  const parsedLimit = Number.parseInt(query.limit, 10);
  const limit = Number.isFinite(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 100) : 50;

  const parsedOffset = Number.parseInt(query.offset, 10);
  const offset = Number.isFinite(parsedOffset) ? Math.max(parsedOffset, 0) : 0;

  const primaryResult = await fetchFromOfficialEndpoint(resourceId, apiKey, {
    commodity,
    state,
    market,
    district,
    limit,
    offset
  });

  if (!primaryResult.ok) {
    return res.status(primaryResult.failure.httpStatus).json({
      isLive: false,
      records: [],
      unit: DEFAULT_UNIT,
      error: primaryResult.failure.message
    });
  }

  const data = primaryResult.data;
  let rawRecords = Array.isArray(data.records) ? data.records : [];
  let usedFallbackSearch = false;

  // data.gov.in filters[...] are exact-match and case-sensitive (e.g. "Bengaluru APMC" vs "Bengaluru").
  // If exact filters returned 0 rows, broaden the query (keeping state if provided) and match substrings.
  if (!rawRecords.length && (commodity || state || market || district)) {
    usedFallbackSearch = true;
    const broader = await fetchFromOfficialEndpoint(resourceId, apiKey, {
      commodity: "",
      state,
      market: "",
      district: "",
      limit: state ? 500 : 200,
      offset: 0
    });

    if (broader.ok && Array.isArray(broader.data.records)) {
      rawRecords = broader.data.records
        .filter(r =>
          matchesSubstring(r.commodity, commodity) &&
          matchesSubstring(r.state, state) &&
          (matchesSubstring(r.market, market) || matchesSubstring(r.district, market)) &&
          matchesSubstring(r.district, district)
        )
        .slice(0, limit);
    }
  }

  const records = rawRecords.map(enrichRecord);
  const summary = summarizeMarkets(records);

  let message = records.length
    ? `Retrieved ${records.length} live mandi record(s) from data.gov.in.`
    : "Connected to data.gov.in, but no records matched your current filters.";

  if (usedFallbackSearch && records.length) {
    message += " (Matched via case-insensitive search.)";
  }

  return res.status(200).json({
    isLive: true,
    records,
    total: data.total ?? records.length,
    count: records.length,
    unit: DEFAULT_UNIT,
    datasetUpdatedAt: data.updated_date || null,
    fetchedAt: new Date().toISOString(),
    filters: { commodity, state, market, district },
    usedFallbackSearch,
    summary,
    message
  });
};
