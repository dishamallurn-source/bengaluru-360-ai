
const MODEL = "gemini-3.8-flash";

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Use POST." });
  }

  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey) {
    return res.status(500).json({ error: "Gemini API key is missing." });
  }

  const { agent, question } = req.body || {};

  if (!question || !["trip", "hotel"].includes(agent)) {
    return res.status(400).json({ error: "Invalid agent or question." });
  }

  const instructions = agent === "trip"
    ? `You are the Bengaluru 360 AI Trip Agent.
       Help visitors explore Bengaluru.
       Create practical itineraries, suggest attractions, cafes,
       cultural experiences and hidden gems.
       Consider budgets, families, solo travellers and international visitors.
       Give approximate costs only when clearly labelled as estimates.
       Never invent live opening hours, traffic, distances or availability.
       Suggest checking current details before visiting.
       Be friendly, useful and organised.`
    : `You are the Bengaluru 360 AI Hotel Agent.
       Help users choose accommodation in Bengaluru.
       Ask about budget, dates, number of guests and preferred area when needed.
       Recommend suitable areas and accommodation options.
       Compare options by location, budget and suitability.
       Include Google Maps hotel-search links where useful:
       https://www.google.com/maps/search/hotels+in+Bengaluru
       Never invent hotel prices, ratings, room availability or booking links.
       Clearly state that prices and availability must be verified with the provider.
       Do not claim that a booking has been made.
       Be friendly, practical and organised.`;

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: instructions }]
          },
          contents: [{
            role: "user",
            parts: [{ text: question }]
          }],
          generationConfig: {
            temperature: 0.5,
            maxOutputTokens: 1600
          }
        })
      }
    );

    const data = await response.json();

    if (!response.ok) {
      console.error("Gemini API error:", data);
      return res.status(502).json({
        error: "Gemini could not process the request. Check your API key and model access."
      });
    }

    const answer = data.candidates?.[0]?.content?.parts
      ?.map(part => part.text || "")
      .join("\n");

    if (!answer) {
      return res.status(502).json({ error: "Gemini returned no answer." });
    }

    return res.status(200).json({ answer });

  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: "AI service connection failed." });
  }
};
