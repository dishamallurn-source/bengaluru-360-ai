const REQUEST_TIMEOUT_MS = 15000;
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

async function fetchDataset(resourceId, apiKey, params) {
  const url = new URL(`https://api.data.gov.in/resource/${encodeURIComponent(resourceId)}`);
  url.searchParams.set("api-key", apiKey);
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", String(params.limit));
  url.searchParams.set("offset", String(params.offset));

  if (params.commodity) url.searchParams.set("filters[commodity]", params.commodity);
  if (params.state) url.searchParams.set("filters[state]", params.state);
  if (params.market) url.searchParams.set("filters[market]", params.market);
  if (params.district) url.searchParams.set("filters[district]", params.district);

  const response = await fetch(url.toString(), {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });

  const rawText = await response.text();
  let data = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      data = { error: `Non-JSON response from data.gov.in (HTTP ${response.status}).` };
    }
  }

  return { response, data };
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

  try {
    let usedFallbackSearch = false;
    let { response, data } = await fetchDataset(resourceId, apiKey, {
      commodity,
      state,
      market,
      district,
      limit,
      offset
    });

    if (!response.ok || data.status === "error") {
      console.error("Mandi API error:", data);
      return res.status(502).json({
        isLive: false,
        records: [],
        unit: DEFAULT_UNIT,
        error: data?.message || data?.error || `Government dataset request failed (HTTP ${response.status}).`
      });
    }

    let rawRecords = Array.isArray(data.records) ? data.records : [];

    // data.gov.in filters[...] are exact-match and case-sensitive. If filters returned 0 rows,
    // fetch a broader slice (up to 100) and perform case-insensitive substring matching.
    if (!rawRecords.length && (commodity || state || market || district)) {
      usedFallbackSearch = true;
      const broader = await fetchDataset(resourceId, apiKey, {
        commodity: "",
        state: "",
        market: "",
        district: "",
        limit: 100,
        offset: 0
      });

      if (broader.response.ok && Array.isArray(broader.data.records)) {
        rawRecords = broader.data.records.filter(r =>
          matchesSubstring(r.commodity, commodity) &&
          matchesSubstring(r.state, state) &&
          (matchesSubstring(r.market, market) || matchesSubstring(r.district, market)) &&
          matchesSubstring(r.district, district)
        );
      }
    }

    const records = rawRecords.map(enrichRecord);
    const summary = summarizeMarkets(records);

    let message = records.length
      ? `Retrieved ${records.length} live mandi record(s) from data.gov.in.`
      : "Connected to data.gov.in, but no records matched your current filters.";

    if (usedFallbackSearch && records.length) {
      message += " (Matched via case-insensitive search across the latest sample.)";
    }

    return res.status(200).json({
      isLive: true,
      records,
      total: data.total ?? records.length,
      count: records.length,
      unit: DEFAULT_UNIT,
      fetchedAt: new Date().toISOString(),
      filters: { commodity, state, market, district },
      usedFallbackSearch,
      summary,
      message
    });
  } catch (error) {
    console.error("Mandi handler error:", error);
    const isTimeout = error?.name === "TimeoutError" || error?.name === "AbortError";
    return res.status(isTimeout ? 504 : 502).json({
      isLive: false,
      records: [],
      unit: DEFAULT_UNIT,
      error: isTimeout
        ? "Government dataset (data.gov.in) timed out. Please retry in a moment."
        : "Could not connect to the government dataset (data.gov.in)."
    });
  }
};
