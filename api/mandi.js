
module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    return res.status(405).json({ error: "Use GET." });
  }

  const apiKey = process.env.DATA_GOV_KEY;
  const resourceId = process.env.MANDI_RESOURCE_ID;

  if (!apiKey || !resourceId) {
    return res.status(200).json({
      isLive: false,
      records: [],
      message: "Mandi API key or dataset resource ID is missing."
    });
  }

  try {
    const url = new URL(
      `https://api.data.gov.in/resource/${encodeURIComponent(resourceId)}`
    );

    url.searchParams.set("api-key", apiKey);
    url.searchParams.set("format", "json");
    url.searchParams.set("limit", "50");

    const response = await fetch(url.toString(), {
      headers: { Accept: "application/json" }
    });

    const data = await response.json();

    if (!response.ok) {
      console.error("Mandi API error:", data);
      return res.status(502).json({
        isLive: false,
        records: [],
        error: "Government dataset request failed."
      });
    }

    return res.status(200).json({
      isLive: true,
      records: Array.isArray(data.records) ? data.records : [],
      total: data.total ?? null,
      message: "Government dataset successfully contacted."
    });

  } catch (error) {
    console.error(error);
    return res.status(502).json({
      isLive: false,
      records: [],
      error: "Could not connect to the government dataset."
    });
  }
};
