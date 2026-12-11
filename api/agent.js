const PRIMARY_MODEL = process.env.GEMINI_MODEL || "gemini-3.8-flash";
const FALLBACK_MODELS = ["gemini-4-hydrogen", "gemini-3.5-flash-lite"];
const REQUEST_TIMEOUT_MS = 25000;

async function readJsonBody(req) {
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

function buildSystemInstruction(agent) {
  if (agent === "trip") {
    return `You are the Bengaluru 360 AI Trip Agent.
Help tourists, international students, expats, families, and local explorers discover Bengaluru.
Create practical, well-paced itineraries with attractions, hidden gems, cafes, restaurants, and local cultural experiences.
Tailor recommendations to the user's trip duration, budget, traveller profile, and interests.
Rules you MUST follow:
1. Clearly label any prices or budgets as approximate estimates (e.g., "~₹400–₹800 est.").
2. Never invent live opening hours, live traffic times, exact live ticket prices, or guaranteed availability. Suggest checking current details before visiting.
3. Organize the response clearly with Markdown headings (##), bullet points, and Day-by-Day sections when relevant.
4. At the very end of your response, include a single compact JSON block wrapped exactly in <!--STOPS_JSON: ... --> containing up to 8 key Bengaluru places mentioned in your itinerary in visit order, using this exact format:
<!--STOPS_JSON:[{"name":"Cubbon Park","day":1,"note":"Morning walk"},{"name":"Lalbagh Botanical Garden","day":1,"note":"Afternoon visit"}]-->
Only include real Bengaluru locations in that JSON array.`;
  }

  return `You are the Bengaluru 360 AI Hotel Agent.
Help visitors (tourists, students, expats, families, solo travellers) choose accommodation in Bengaluru, including hotels, hostels, and serviced apartments.
Recommend suitable Bengaluru neighbourhoods and specific well-known accommodation options matching the user's budget, accommodation type, area, and guest count.
Rules you MUST follow:
1. NEVER invent live room prices, live room availability, or fabricated review scores/ratings.
2. Any price ranges you mention MUST be explicitly labelled as rough historical/category estimates (e.g., "Estimated ~₹2,000–₹3,500/night — verify live rate"). Never present estimates as live verified prices.
3. Clearly state that prices, ratings, and availability must be verified on booking platforms before booking, and never claim a booking has been made.
4. Include helpful neighbourhood guidance (commute, vibe, who it suits).
5. At the very end of your response, include a single compact JSON block wrapped exactly in <!--HOTELS_JSON: ... --> with 3 to 5 compared accommodation options in this exact format:
<!--HOTELS_JSON:[{"name":"Property or Hostel Name","type":"Hotel|Hostel|Serviced Apartment","neighbourhood":"Indiranagar","estimatedRange":"~₹2,500–₹4,500/night (est.)","ratingNote":"Verify live rating on booking site","bestFor":"Cafes, metro access & nightlife"}]-->
Keep the JSON valid and compact on one line.`;
}

function buildUserPrompt(agent, question, options = {}) {
  const parts = [`User request: ${question}`];

  if (agent === "trip") {
    const details = [];
    if (options.duration) details.push(`Duration: ${options.duration}`);
    if (options.budget) details.push(`Budget: ${options.budget}`);
    if (options.travelerType) details.push(`Traveller profile: ${options.travelerType}`);
    if (options.interests) details.push(`Interests: ${options.interests}`);
    if (details.length) {
      parts.push(`Preferences:\n- ${details.join("\n- ")}`);
    }
  } else if (agent === "hotel") {
    const details = [];
    if (options.area && options.area !== "Any") details.push(`Preferred neighbourhood: ${options.area}`);
    if (options.accommodationType && options.accommodationType !== "All") {
      details.push(`Accommodation type: ${options.accommodationType}`);
    }
    if (options.budget) details.push(`Budget tier: ${options.budget}`);
    if (options.minRating && options.minRating !== "Any") {
      details.push(`Rating preference: ${options.minRating} (remind user to verify live ratings)`);
    }
    if (options.guests) details.push(`Guests: ${options.guests}`);
    if (details.length) {
      parts.push(`Filters:\n- ${details.join("\n- ")}`);
    }
  }

  return parts.join("\n\n");
}

function buildGenerationConfig(model) {
  const config = {
    maxOutputTokens: 4096
  };

  if (model.startsWith("gemini-3.8") || model.startsWith("gemini-4")) {
    config.thinkingConfig = { thinkingLevel: "low" };
  }

  if (!model.startsWith("gemini-4")) {
    config.temperature = 0.55;
  }

  return config;
}

async function callGemini({ apiKey, model, instructions, prompt }) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: instructions }]
      },
      contents: [{
        role: "user",
        parts: [{ text: prompt }]
      }],
      generationConfig: buildGenerationConfig(model)
    })
  });

  const rawText = await response.text();
  let data = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      data = { error: { message: `Non-JSON upstream response (HTTP ${response.status}).` } };
    }
  }

  return { response, data };
}

function extractTrailingJson(text, marker) {
  const regex = new RegExp(`<!--${marker}:([\\s\\S]*?)-->`, "i");
  const match = text.match(regex);
  if (!match) {
    return { cleanText: text.trim(), items: [] };
  }
  const cleanText = text.replace(regex, "").trim();
  try {
    const parsed = JSON.parse(match[1].trim());
    return {
      cleanText,
      items: Array.isArray(parsed) ? parsed : []
    };
  } catch {
    return { cleanText, items: [] };
  }
}

function formatGeminiError(status, apiError) {
  const rawMessage = apiError?.message || "";
  const lower = rawMessage.toLowerCase();

  if (status === 400 && lower.includes("api key")) {
    return { status: 502, message: "The configured Gemini API key appears invalid. Verify GEMINI_API_KEY in Vercel environment variables." };
  }
  if (status === 401 || status === 403) {
    return { status: 502, message: "Gemini API rejected the request (permission denied). Check GEMINI_API_KEY restrictions and Gemini API enablement." };
  }
  if (status === 404) {
    return { status: 502, message: `Gemini model could not be found on v1beta (${rawMessage || "404"}).` };
  }
  if (status === 429) {
    return { status: 429, message: "Gemini API rate limit or quota reached. Please wait a moment and try again." };
  }
  if (rawMessage) {
    return { status: 502, message: `Gemini API error (${status}): ${rawMessage}` };
  }
  return { status: 502, message: `Gemini could not process the request (HTTP ${status}).` };
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed. Use POST." });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(503).json({
      error: "Gemini API key is not configured on the server (GEMINI_API_KEY is missing).",
      missingConfig: true
    });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return res.status(400).json({ error: err.message || "Invalid request payload." });
  }

  const { agent, question, options } = body || {};
  const cleanQuestion = typeof question === "string" ? question.trim() : "";

  if (!cleanQuestion || !["trip", "hotel"].includes(agent)) {
    return res.status(400).json({ error: "Provide a valid agent ('trip' or 'hotel') and a non-empty question." });
  }

  if (cleanQuestion.length > 1500) {
    return res.status(400).json({ error: "Question is too long. Please keep it under 1500 characters." });
  }

  const instructions = buildSystemInstruction(agent);
  const prompt = buildUserPrompt(agent, cleanQuestion, options || {});
  const modelsToTry = [PRIMARY_MODEL, ...FALLBACK_MODELS.filter(m => m !== PRIMARY_MODEL)];

  try {
    let lastError = null;

    for (let i = 0; i < modelsToTry.length; i++) {
      const model = modelsToTry[i];
      const { response, data } = await callGemini({ apiKey, model, instructions, prompt });

      if (response.ok) {
        const candidate = data.candidates?.[0];
        const rawAnswer = candidate?.content?.parts
          ?.map(part => (part.thought ? "" : part.text || ""))
          .join("\n")
          .trim();

        if (!rawAnswer) {
          const finishReason = candidate?.finishReason || data.promptFeedback?.blockReason || "EMPTY";
          if (finishReason === "SAFETY" || finishReason === "RECITATION") {
            return res.status(422).json({
              error: `The AI response was filtered (${finishReason}). Please rephrase your query.`
            });
          }
          lastError = {
            status: 502,
            message: `Gemini returned an empty response (reason: ${finishReason}).`
          };
          continue;
        }

        const marker = agent === "trip" ? "STOPS_JSON" : "HOTELS_JSON";
        const { cleanText, items } = extractTrailingJson(rawAnswer, marker);

        return res.status(200).json({
          answer: cleanText,
          modelUsed: model,
          finishReason: candidate?.finishReason || "STOP",
          stops: agent === "trip" ? items : undefined,
          comparisons: agent === "hotel" ? items : undefined
        });
      }

      console.error(`Gemini API error (${model}, HTTP ${response.status}):`, data?.error || data);
      lastError = formatGeminiError(response.status, data?.error);

      // Only fall back to another model if the model ID itself isn't available (404) or rate limited (429)
      const shouldRetryNextModel = response.status === 404 || response.status === 429;
      if (!shouldRetryNextModel) {
        return res.status(lastError.status).json({ error: lastError.message });
      }
    }

    return res.status(lastError?.status || 502).json({
      error: lastError?.message || "Gemini could not process the request."
    });
  } catch (error) {
    console.error("Agent handler error:", error);
    const isTimeout = error?.name === "TimeoutError" || error?.name === "AbortError";
    return res.status(isTimeout ? 504 : 500).json({
      error: isTimeout
        ? "Gemini API timed out before responding. Please try a shorter query or try again."
        : "AI service connection failed. Please try again."
    });
  }
};
