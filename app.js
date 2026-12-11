const DATA = window.B360_DATA;
let activeAgent = "trip";
let activeLanguage = "en";
let activeCurrency = "INR";
let fxRates = { ...DATA.fallbackFxRates };
let fxSourceLabel = "Static indicative reference (not live FX)";

let currentTripState = null;
let loadedMandiRecords = [];

// =========================================================
// 1. Safe Formatting & Markdown Helpers
// =========================================================
function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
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

function renderSafeMarkdown(markdown) {
  const escaped = escapeHtml(markdown);
  const lines = escaped.split(/\r?\n/);
  let html = "";
  let inUl = false;
  let inOl = false;

  const closeLists = () => {
    if (inUl) { html += "</ul>"; inUl = false; }
    if (inOl) { html += "</ol>"; inOl = false; }
  };

  const inlineFormat = (txt) => txt
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>")
    .replace(/(https:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeLists();
      continue;
    }
    if (/^###\s+/.test(line)) {
      closeLists();
      html += `<h4>${inlineFormat(line.replace(/^###\s+/, ""))}</h4>`;
    } else if (/^##\s+/.test(line)) {
      closeLists();
      html += `<h3>${inlineFormat(line.replace(/^##\s+/, ""))}</h3>`;
    } else if (/^#\s+/.test(line)) {
      closeLists();
      html += `<h2>${inlineFormat(line.replace(/^#\s+/, ""))}</h2>`;
    } else if (/^[-*•]\s+/.test(line)) {
      if (inOl) { html += "</ol>"; inOl = false; }
      if (!inUl) { html += "<ul>"; inUl = true; }
      html += `<li>${inlineFormat(line.replace(/^[-*•]\s+/, ""))}</li>`;
    } else if (/^\d+\.\s+/.test(line)) {
      if (inUl) { html += "</ul>"; inUl = false; }
      if (!inOl) { html += "<ol>"; inOl = true; }
      html += `<li>${inlineFormat(line.replace(/^\d+\.\s+/, ""))}</li>`;
    } else {
      closeLists();
      html += `<p>${inlineFormat(line)}</p>`;
    }
  }
  closeLists();
  return html;
}

function setStatus(elId, type, message, showSpinner = false) {
  const el = document.getElementById(elId);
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

function haversineKm(lat1, lon1, lat2, lon2) {
  const toRad = d => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatInrWithCurrency(inrAmount) {
  const n = Number(inrAmount);
  if (!Number.isFinite(n)) return "N/A";
  const inrFormatted = `₹${Math.round(n).toLocaleString("en-IN")}`;
  if (activeCurrency === "INR") return inrFormatted;
  const rate = fxRates[activeCurrency];
  const sym = activeCurrency === "USD" ? "$" : "€";
  if (!rate) return inrFormatted;
  const converted = (n * rate).toFixed(2);
  return `${inrFormatted} (~${sym}${converted} est.)`;
}

// =========================================================
// 2. Navigation, Language & Currency
// =========================================================
function switchAgent(agent) {
  activeAgent = agent;
  ["trip", "hotel", "mandi", "intl"].forEach(name => {
    const panel = document.getElementById(`panel-${name}`);
    if (panel) panel.classList.toggle("hidden", name !== agent);

    const navBtn = document.querySelector(`.nav-tab[data-tab="${name}"]`);
    if (navBtn) {
      navBtn.classList.toggle("active", name === agent);
      navBtn.setAttribute("aria-selected", String(name === agent));
    }

    const card = document.getElementById(`card-${name}`);
    if (card) {
      card.classList.toggle("active", name === agent);
      const btn = card.querySelector("button");
      if (btn) {
        if (name === "hotel") btn.className = name === agent ? "btn btn-teal" : "btn btn-secondary";
        else btn.className = name === agent ? "btn btn-primary" : "btn btn-secondary";
      }
    }
  });

  if (agent === "mandi" && !window.__mandiLoadedOnce) {
    loadMandi();
  }
  setTimeout(() => map.invalidateSize(), 120);
}

function jumpToAgent(agent) {
  switchAgent(agent);
  const panel = document.getElementById(`panel-${agent}`);
  if (panel) {
    panel.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

function applyLanguage() {
  activeLanguage = document.getElementById("uiLang").value;
  const dict = DATA.i18n[activeLanguage] || DATA.i18n.en;
  document.querySelectorAll("[data-i18n]").forEach(el => {
    const key = el.getAttribute("data-i18n");
    if (dict[key]) {
      if (key === "heroHeadline" && activeLanguage === "en") {
        el.innerHTML = 'Explore Bengaluru. <span>Your Way.</span>';
      } else {
        el.textContent = dict[key];
      }
    }
  });
  const langNotice = document.getElementById("langNotice");
  if (langNotice) langNotice.remove();
  if (activeLanguage !== "en") {
    const notice = document.createElement("div");
    notice.id = "langNotice";
    notice.className = "pill pill-teal";
    notice.textContent = "Core labels & AI responses adapted · Government Mandi fields remain in English";
    document.querySelector(".hero-content")?.appendChild(notice);
  }
}

function applyCurrency() {
  activeCurrency = document.getElementById("uiCurrency").value;
  const badge = document.getElementById("fxRateBadge");

  if (activeCurrency === "INR") {
    badge.textContent = "Currency display: INR (₹)";
  } else {
    fxSourceLabel = "Indicative static reference — verify live FX rate";
    const r = fxRates[activeCurrency];
    const sym = activeCurrency === "USD" ? "$" : "€";
    badge.textContent = `1,000 INR ≈ ${sym}${(1000 * r).toFixed(2)} (${fxSourceLabel})`;
  }

  if (currentTripState) {
    displayTripResult(currentTripState);
  }
  if (loadedMandiRecords.length) {
    renderMandiTable(loadedMandiRecords);
    renderCommodityCards(loadedMandiRecords);
  }
}

// =========================================================
// 3. Homepage Featured Destinations & Discovery Preview
// =========================================================
function renderFeaturedDestinations() {
  const grid = document.getElementById("featuredDestGrid");
  grid.innerHTML = "";
  DATA.featuredDestinations.forEach(dest => {
    const card = document.createElement("article");
    card.className = "dest-card";
    card.innerHTML = `
      <div class="dest-img-wrap">
        <img src="${escapeHtml(dest.image)}" alt="${escapeHtml(dest.title)}" loading="lazy">
        <span class="dest-tag">${escapeHtml(dest.tag)}</span>
      </div>
      <div class="dest-body">
        <div>
          <h3>${escapeHtml(dest.title)}</h3>
          <p>${escapeHtml(dest.summary)}</p>
        </div>
        <div>
          <div class="dest-tip">${escapeHtml(dest.tip)}</div>
          <div style="display:flex; gap:8px; margin-top:10px; flex-wrap:wrap;">
            <button type="button" class="btn btn-secondary btn-sm" data-focus-place="${escapeHtml(dest.placeName)}">Map Pin</button>
            <button type="button" class="btn btn-primary btn-sm" data-plan-place="${escapeHtml(dest.title)}">Plan Around This</button>
          </div>
        </div>
      </div>
    `;
    grid.appendChild(card);
  });
}

function selectDiscoveryVibe(vibeKey, btn) {
  document.querySelectorAll("#vibeChips .chip").forEach(c => c.classList.remove("active"));
  if (btn) btn.classList.add("active");

  const vibe = DATA.discoveryVibes[vibeKey] || DATA.discoveryVibes.morning;
  document.getElementById("discoverySubtitle").textContent = vibe.subtitle;
  const grid = document.getElementById("discoveryGrid");
  grid.innerHTML = "";

  vibe.stops.forEach((stopName, idx) => {
    const place = DATA.places.find(p => p.name === stopName);
    if (!place) return;
    const item = document.createElement("div");
    item.className = "preview-stop";
    item.innerHTML = `
      <div>
        <div style="display:flex; justify-content:space-between; gap:6px; margin-bottom:4px;">
          <span class="pill pill-teal">Stop ${idx + 1}</span>
          ${place.accessible ? '<span class="pill">♿ Step-free</span>' : ""}
        </div>
        <strong>${escapeHtml(place.name)}</strong>
        <span style="display:block; margin-top:4px;">${escapeHtml(place.desc)}</span>
      </div>
      <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
        <span style="font-size:0.74rem; color:#94a3b8;">${escapeHtml(place.bestTime)}</span>
        <button type="button" class="btn btn-secondary btn-sm" data-focus-place="${escapeHtml(place.name)}">Locate</button>
      </div>
    `;
    grid.appendChild(item);
  });
}

function planAroundPlace(placeTitle) {
  switchAgent("trip");
  document.getElementById("tripQuestion").value = `Plan a Bengaluru itinerary anchored around ${placeTitle} with nearby cafes and cultural highlights.`;
  document.getElementById("panel-trip").scrollIntoView({ behavior: "smooth" });
  document.getElementById("tripQuestion").focus();
}

// =========================================================
// 4. Leaflet Map & Category / Route Controls
// =========================================================
const map = L.map("map").setView([12.9716, 77.5946], 12);
L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
}).addTo(map);

const baseLayer = L.layerGroup().addTo(map);
const routeLayer = L.layerGroup().addTo(map);
let currentRouteBounds = null;
const markerIndex = new Map();

function renderBaseMarkers(category = "all") {
  baseLayer.clearLayers();
  markerIndex.clear();

  const filtered = DATA.places.filter(p => {
    if (category === "all") return true;
    if (category === "accessible") return p.accessible;
    if (category === "family") return p.familyFriendly;
    return p.cat === category;
  });

  filtered.forEach(place => {
    const tags = [
      place.familyFriendly ? "Family-friendly" : "",
      place.accessible ? "Step-free paths" : ""
    ].filter(Boolean).join(" · ");

    const marker = L.marker([place.lat, place.lng]);
    marker.bindPopup(
      `<strong>${escapeHtml(place.name)}</strong><br>` +
      `<span style="font-size:12px;color:#334155;">${escapeHtml(place.desc)}</span><br>` +
      `<span style="font-size:11px;color:#0f766e;">Metro/Transit: ${escapeHtml(place.metro)}</span><br>` +
      (tags ? `<span style="font-size:11px;color:#6d28d9;">${escapeHtml(tags)}</span><br>` : "") +
      `<a href="https://www.openstreetmap.org/?mlat=${place.lat}&mlon=${place.lng}#map=16/${place.lat}/${place.lng}" target="_blank" rel="noopener noreferrer" style="font-size:12px;">View on OpenStreetMap ↗</a>`
    );
    marker.addTo(baseLayer);
    markerIndex.set(place.name, marker);
  });
}

function filterMapCategory(cat, btn) {
  document.querySelectorAll("#mapCategoryChips .chip").forEach(c => c.classList.remove("active"));
  if (btn) btn.classList.add("active");
  renderBaseMarkers(cat);
}

function resetMapView() {
  map.setView([12.9716, 77.5946], 12);
}

function focusPlaceOnMap(placeName) {
  const place = DATA.places.find(p => p.name === placeName);
  if (!place) return;
  document.getElementById("mapSection").scrollIntoView({ behavior: "smooth" });
  setTimeout(() => {
    map.setView([place.lat, place.lng], 15);
    const marker = markerIndex.get(place.name);
    if (marker) marker.openPopup();
  }, 220);
}

function findMatchingPlace(stopName) {
  if (!stopName) return null;
  const q = stopName.toLowerCase().trim();
  return DATA.places.find(p =>
    p.name.toLowerCase() === q ||
    p.name.toLowerCase().includes(q) ||
    q.includes(p.name.toLowerCase()) ||
    p.aliases.some(alias => q.includes(alias))
  ) || null;
}

function plotTripStops(stops, itineraryText) {
  routeLayer.clearLayers();
  const matched = [];
  const seen = new Set();

  if (Array.isArray(stops)) {
    stops.forEach(stop => {
      const place = findMatchingPlace(stop?.name);
      if (place && !seen.has(place.name)) {
        seen.add(place.name);
        matched.push({
          ...place,
          note: stop.note || place.desc,
          day: stop.day || 1,
          timeOfDay: stop.timeOfDay || "",
          estimatedCost: stop.estimatedCost || ""
        });
      }
    });
  }

  if (matched.length < 2 && itineraryText) {
    const lower = itineraryText.toLowerCase();
    DATA.places.forEach(place => {
      const mentioned = lower.includes(place.name.toLowerCase()) ||
        place.aliases.some(a => lower.includes(a));
      if (mentioned && !seen.has(place.name) && matched.length < 8) {
        seen.add(place.name);
        matched.push({ ...place, note: place.desc, day: 1 });
      }
    });
  }

  const banner = document.getElementById("routeBanner");
  const listEl = document.getElementById("routeStopsList");
  const distEl = document.getElementById("routeDistText");
  listEl.innerHTML = "";

  if (!matched.length) {
    banner.classList.add("hidden");
    currentRouteBounds = null;
    return matched;
  }

  const latLngs = [];
  let totalDirectKm = 0;

  matched.forEach((stop, index) => {
    const num = index + 1;
    latLngs.push([stop.lat, stop.lng]);
    if (index > 0) {
      totalDirectKm += haversineKm(matched[index - 1].lat, matched[index - 1].lng, stop.lat, stop.lng);
    }

    const icon = L.divIcon({
      className: "",
      html: `<div class="numbered-marker">${num}</div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14]
    });

    L.marker([stop.lat, stop.lng], { icon })
      .bindPopup(`<strong>Stop ${num}: ${escapeHtml(stop.name)}</strong><br><span style="font-size:12px;">${escapeHtml(stop.note)}</span>`)
      .addTo(routeLayer);

    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = "chip active";
    pill.style.margin = "0";
    pill.textContent = `${num}. ${stop.name}`;
    pill.onclick = () => focusPlaceOnMap(stop.name);
    listEl.appendChild(pill);
  });

  if (latLngs.length >= 2) {
    L.polyline(latLngs, { color: "#2dd4bf", weight: 4, opacity: 0.9, dashArray: "8, 8" }).addTo(routeLayer);
    distEl.textContent = `(approx. ${totalDirectKm.toFixed(1)} km straight-line span — verify live road travel times)`;
  } else {
    distEl.textContent = "";
  }

  currentRouteBounds = L.latLngBounds(latLngs);
  fitRouteBounds();

  const first = matched[0];
  const last = matched[matched.length - 1];
  document.getElementById("osmRouteLink").href = matched.length >= 2
    ? `https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=${first.lat}%2C${first.lng}%3B${last.lat}%2C${last.lng}`
    : `https://www.openstreetmap.org/?mlat=${first.lat}&mlon=${first.lng}#map=15/${first.lat}/${first.lng}`;

  banner.classList.remove("hidden");
  return matched;
}

function fitRouteBounds() {
  if (currentRouteBounds) {
    map.fitBounds(currentRouteBounds, { padding: [40, 40], maxZoom: 14 });
  }
}

function clearTripRoute() {
  routeLayer.clearLayers();
  currentRouteBounds = null;
  document.getElementById("routeBanner").classList.add("hidden");
}

// =========================================================
// 5. Trip Agent Logic (Baseline + Timeline/Save Hooks)
// =========================================================
function useTripPreset(text) {
  document.getElementById("tripQuestion").value = text;
  document.getElementById("tripQuestion").focus();
}

function renderTripTimeline(stops, matchedPlaces) {
  const box = document.getElementById("tripTimeline");
  const list = Array.isArray(stops) && stops.length ? stops : matchedPlaces;
  if (!list || !list.length) {
    box.innerHTML = `<div class="empty-state" style="margin:0;"><strong>Text Itinerary Generated</strong>Check the narrative plan on the right. Add well-known landmarks to plot numbered stops on the map.</div>`;
    return;
  }

  const byDay = new Map();
  list.forEach(s => {
    const day = Number(s.day) || 1;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(s);
  });

  let html = `<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px;">
    <strong>Visual Day-by-Day Timeline</strong>
    <span class="pill pill-teal">Click any stop to locate</span>
  </div>`;

  Array.from(byDay.entries()).sort((a, b) => a[0] - b[0]).forEach(([day, items]) => {
    html += `<div class="timeline-day"><div class="timeline-day-title">Day ${day}</div><div class="timeline-list">`;
    items.forEach((item, idx) => {
      const verified = findMatchingPlace(item.name);
      html += `
        <div class="timeline-item" ${verified ? `data-focus-place="${escapeHtml(verified.name)}"` : ""}>
          <div class="timeline-item-head">
            <strong>${escapeHtml(item.name || `Stop ${idx + 1}`)}</strong>
            <span class="pill ${verified ? "pill-live" : "pill-warn"}">${verified ? "Verified Pin" : "AI Suggestion"}</span>
          </div>
          <div style="font-size:0.83rem; color:#94a3b8; margin-top:4px;">${escapeHtml(item.note || verified?.desc || "")}</div>
          <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:6px; font-size:0.75rem; color:#cbd5e1;">
            ${item.timeOfDay ? `<span>🕒 ${escapeHtml(item.timeOfDay)}</span>` : ""}
            ${item.estimatedCost ? `<span>💰 ${escapeHtml(item.estimatedCost)} (est.)</span>` : ""}
            ${verified ? `<span>🚇 ${escapeHtml(verified.metro)}</span>` : ""}
          </div>
        </div>
      `;
    });
    html += `</div></div>`;
  });

  box.innerHTML = html;
}

function refreshSavedTripsDropdown() {
  const select = document.getElementById("tripSavedSelect");
  let saved = [];
  try {
    saved = JSON.parse(localStorage.getItem("b360_saved_trips") || "[]");
  } catch { saved = []; }
  select.innerHTML = `<option value="">Load a saved itinerary (${saved.length})...</option>`;
  saved.forEach((t, idx) => {
    select.add(new Option(`${t.title} (${t.savedAt})`, String(idx)));
  });
}

function saveCurrentTrip() {
  if (!currentTripState) return;
  let saved = [];
  try {
    saved = JSON.parse(localStorage.getItem("b360_saved_trips") || "[]");
  } catch { saved = []; }
  saved.unshift({
    title: currentTripState.question.slice(0, 48),
    savedAt: new Date().toLocaleDateString(),
    ...currentTripState
  });
  localStorage.setItem("b360_saved_trips", JSON.stringify(saved.slice(0, 10)));
  refreshSavedTripsDropdown();
  setStatus("tripStatus", "success", "Itinerary saved locally in this browser.");
}

function loadSavedTrip(idxStr) {
  if (idxStr === "") return;
  try {
    const saved = JSON.parse(localStorage.getItem("b360_saved_trips") || "[]");
    const item = saved[Number(idxStr)];
    if (!item) return;
    currentTripState = item;
    displayTripResult(item);
    setStatus("tripStatus", "success", `Loaded saved itinerary (${item.savedAt}).`);
  } catch { /* ignore */ }
}

function downloadCurrentTrip() {
  if (!currentTripState) return;
  const content = `# Bengaluru 360 AI Itinerary\n\nPrompt: ${currentTripState.question}\nGenerated: ${new Date().toISOString()}\nNote: Estimated prices and timings must be verified locally.\n\n${currentTripState.answer}\n`;
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "bengaluru-itinerary.md";
  a.click();
  URL.revokeObjectURL(url);
}

function estimateTripBudgetBreakdown(budgetLabel, durationLabel) {
  const daysMatch = String(durationLabel || "2").match(/\d+/);
  const days = daysMatch ? Number(daysMatch[0]) : 2;
  let perDay = { entry: 250, meals: 1400, transit: 700 };
  if (String(budgetLabel).includes("Budget")) {
    perDay = { entry: 100, meals: 650, transit: 350 };
  } else if (String(budgetLabel).includes("Premium")) {
    perDay = { entry: 600, meals: 3500, transit: 1800 };
  }
  const totalEntry = perDay.entry * days;
  const totalMeals = perDay.meals * days;
  const totalTransit = perDay.transit * days;
  return {
    days,
    totalEntry,
    totalMeals,
    totalTransit,
    grandTotal: totalEntry + totalMeals + totalTransit
  };
}

function displayTripResult(data) {
  document.getElementById("tripEmptyState").classList.add("hidden");
  document.getElementById("tripOutput").innerHTML = renderSafeMarkdown(data.answer);
  const matched = plotTripStops(data.stops || [], data.answer);
  renderTripTimeline(data.stops || [], matched);

  const b = estimateTripBudgetBreakdown(
    data.budget || document.getElementById("tripBudget").value,
    data.duration || document.getElementById("tripDuration").value
  );

  const budgetBar = document.getElementById("tripBudgetBar");
  budgetBar.innerHTML = `
    <div>
      <strong>Estimated ${b.days}-Day Budget Breakdown (${formatInrWithCurrency(b.grandTotal)} total est.)</strong>
      <span style="display:block; font-size:0.82rem; color:#94a3b8; margin-top:3px;">
        Sightseeing: ${formatInrWithCurrency(b.totalEntry)} · Meals/Cafes: ${formatInrWithCurrency(b.totalMeals)} · Local Metro/Cabs: ${formatInrWithCurrency(b.totalTransit)}
      </span>
    </div>
    <span class="pill pill-warn">Category Estimate · Not Live Pricing</span>
  `;
  budgetBar.classList.remove("hidden");
  document.getElementById("tripActionsBar").classList.remove("hidden");
  document.getElementById("tripResultsGrid").classList.remove("hidden");
}

async function askTripAgent() {
  const questionEl = document.getElementById("tripQuestion");
  const btn = document.getElementById("tripSubmitBtn");
  const skel = document.getElementById("tripSkeleton");

  const duration = document.getElementById("tripDuration").value;
  const budget = document.getElementById("tripBudget").value;
  const travelerType = document.getElementById("tripTraveler").value;
  const interests = document.getElementById("tripInterests").value;
  const dietary = document.getElementById("tripDietary").value;
  const accessibility = document.getElementById("tripAccess").value;

  let question = questionEl.value.trim();
  if (!question) {
    question = `Create a ${duration} Bengaluru itinerary for a ${travelerType} on a ${budget} budget focusing on ${interests}.`;
    questionEl.value = question;
  }

  btn.disabled = true;
  document.getElementById("tripEmptyState").classList.add("hidden");
  document.getElementById("tripResultsGrid").classList.add("hidden");
  document.getElementById("tripActionsBar").classList.add("hidden");
  document.getElementById("tripBudgetBar").classList.add("hidden");
  skel.classList.remove("hidden");
  setStatus("tripStatus", "loading", "Trip Agent is crafting your day-by-day itinerary & map stops...", true);

  try {
    const response = await fetch("/api/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent: "trip",
        question,
        options: { duration, budget, travelerType, interests, dietary, accessibility, language: activeLanguage }
      })
    });

    const data = await safeReadJson(response);
    if (response.status === 401) {
      window.location.replace("/");
      return;
    }
    if (!response.ok) throw new Error(data.error || `Request failed (HTTP ${response.status}).`);

    currentTripState = { question, budget, duration, answer: data.answer, stops: data.stops || [], modelUsed: data.modelUsed };
    displayTripResult(currentTripState);

    setStatus(
      "tripStatus",
      "success",
      `Itinerary ready${data.modelUsed ? ` (${data.modelUsed})` : ""}. Verify live opening hours & transit before travelling.`
    );
  } catch (error) {
    setStatus("tripStatus", "error", error.message || "Could not reach Trip Agent.");
  } finally {
    skel.classList.add("hidden");
    btn.disabled = false;
  }
}

// =========================================================
// 6. Hotel Agent Logic
// =========================================================
function buildVerifiedHotelLinks(queryName, area) {
  const locationPart = area && area !== "Any" ? `${area} Bengaluru` : "Bengaluru";
  const searchQuery = queryName ? `${queryName} ${locationPart}` : `hotels in ${locationPart}`;
  return {
    maps: `https://www.google.com/maps/search/${encodeURIComponent(searchQuery)}`,
    booking: `https://www.booking.com/searchresults.html?ss=${encodeURIComponent(queryName ? `${queryName}, Bengaluru` : `${locationPart}, India`)}`
  };
}

function updateNeighbourhoodGuide() {
  const area = document.getElementById("hotelArea").value;
  const info = DATA.neighbourhoods[area];
  const titleEl = document.getElementById("nbTitle");
  const descEl = document.getElementById("nbDesc");
  const pcEl = document.getElementById("nbProsCons");
  const transitEl = document.getElementById("nbTransitBadge");
  const linksEl = document.getElementById("nbQuickLinks");

  if (info) {
    titleEl.textContent = info.title;
    descEl.textContent = `${info.desc} Best for: ${info.bestFor}.`;
    transitEl.textContent = `🚇 ${info.transit}`;
    pcEl.innerHTML = `
      <div><strong style="color:#6ee7b7;">Pros</strong><ul>${info.pros.map(p => `<li>${escapeHtml(p)}</li>`).join("")}</ul></div>
      <div><strong style="color:#fcd34d;">Trade-offs</strong><ul>${info.cons.map(c => `<li>${escapeHtml(c)}</li>`).join("")}</ul></div>
    `;
    pcEl.classList.remove("hidden");
    map.setView([info.lat, info.lng], 13);
  } else {
    titleEl.textContent = "Select a Bengaluru neighbourhood to inspect transit & pros/cons";
    descEl.textContent = "Compare Indiranagar (cafes & metro), Koramangala (student hostels), MG Road (sightseeing), Jayanagar (families), or Whitefield (tech corridor).";
    transitEl.textContent = "Choose an area for metro/bus info";
    pcEl.classList.add("hidden");
  }

  const links = buildVerifiedHotelLinks("", area);
  linksEl.innerHTML = `
    <a class="ext-link" href="${links.maps}" target="_blank" rel="noopener noreferrer">🗺️ Google Maps (${escapeHtml(area === "Any" ? "Bengaluru" : area)}) ↗</a>
    <a class="ext-link" href="${links.booking}" target="_blank" rel="noopener noreferrer">🔍 Booking.com Search ↗</a>
  `;
}

function toggleNeighbourhoodMatrix() {
  const wrap = document.getElementById("nbMatrixWrap");
  if (!wrap.classList.contains("hidden")) {
    wrap.classList.add("hidden");
    return;
  }
  const entries = Object.entries(DATA.neighbourhoods);
  wrap.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Neighbourhood</th>
          <th>Best For</th>
          <th>Transit</th>
          <th>Key Pros</th>
          <th>Trade-offs</th>
        </tr>
      </thead>
      <tbody>
        ${entries.map(([name, info]) => `
          <tr>
            <td><strong>${escapeHtml(name)}</strong></td>
            <td>${escapeHtml(info.bestFor)}</td>
            <td>${escapeHtml(info.transit)}</td>
            <td>${escapeHtml(info.pros.join(" · "))}</td>
            <td>${escapeHtml(info.cons.join(" · "))}</td>
          </tr>
        `).join("")}
      </tbody>
    </table>
  `;
  wrap.classList.remove("hidden");
}

function useHotelPreset(text) {
  document.getElementById("hotelQuestion").value = text;
  document.getElementById("hotelQuestion").focus();
}

function renderHotelComparisons(items) {
  const container = document.getElementById("hotelComparisons");
  const tableWrap = document.getElementById("hotelCompareTableWrap");
  container.innerHTML = "";
  tableWrap.innerHTML = "";

  if (!Array.isArray(items) || !items.length) {
    container.classList.add("hidden");
    tableWrap.classList.add("hidden");
    return;
  }

  items.forEach(item => {
    const name = item?.name || "Recommended Option";
    const area = item?.neighbourhood || document.getElementById("hotelArea").value || "Bengaluru";
    const links = buildVerifiedHotelLinks(name, area);
    const pros = Array.isArray(item?.pros) ? item.pros : (item?.bestFor ? [item.bestFor] : []);
    const cons = Array.isArray(item?.cons) ? item.cons : ["Verify live cancellation & rates"];

    const card = document.createElement("div");
    card.className = "compare-card";
    card.innerHTML = `
      <div>
        <div style="display:flex; justify-content:space-between; gap:8px; align-items:flex-start; margin-bottom:6px;">
          <h4>${escapeHtml(name)}</h4>
          <span class="pill pill-teal">${escapeHtml(item?.type || "Stay")}</span>
        </div>
        <div style="font-size:0.83rem; color:#94a3b8; margin-bottom:8px;">📍 ${escapeHtml(area)}</div>
        <div style="margin-bottom:10px;">
          <span class="pill pill-warn">${escapeHtml(item?.estimatedRange || "Category estimate — verify live")}</span>
        </div>
        <div class="pros-cons-mini" style="margin-bottom:8px;">
          <div><strong style="color:#6ee7b7;">Pros</strong><ul>${pros.map(p => `<li>${escapeHtml(p)}</li>`).join("")}</ul></div>
          <div><strong style="color:#fcd34d;">Consider</strong><ul>${cons.map(c => `<li>${escapeHtml(c)}</li>`).join("")}</ul></div>
        </div>
        <div style="font-size:0.78rem; color:#94a3b8;">⭐ ${escapeHtml(item?.ratingNote || "Verify live ratings & availability")}</div>
      </div>
      <div style="display:flex; gap:8px; flex-wrap:wrap;">
        <a class="ext-link" href="${links.maps}" target="_blank" rel="noopener noreferrer">Google Maps ↗</a>
        <a class="ext-link" href="${links.booking}" target="_blank" rel="noopener noreferrer">Booking.com ↗</a>
      </div>
    `;
    container.appendChild(card);
  });

  // Side-by-side comparison table
  tableWrap.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Stay Option</th>
          <th>Type</th>
          <th>Neighbourhood</th>
          <th>Estimated Band (Not Live)</th>
          <th>Pros</th>
          <th>Consider</th>
          <th>Verify Live</th>
        </tr>
      </thead>
      <tbody>
        ${items.map(item => {
          const area = item?.neighbourhood || "Bengaluru";
          const links = buildVerifiedHotelLinks(item?.name || "", area);
          const prosText = Array.isArray(item?.pros) ? item.pros.join(", ") : (item?.bestFor || "—");
          const consText = Array.isArray(item?.cons) ? item.cons.join(", ") : "Verify live rate";
          return `
            <tr>
              <td><strong>${escapeHtml(item?.name || "Option")}</strong></td>
              <td>${escapeHtml(item?.type || "Stay")}</td>
              <td>${escapeHtml(area)}</td>
              <td><span class="pill pill-warn">${escapeHtml(item?.estimatedRange || "Estimate")}</span></td>
              <td>${escapeHtml(prosText)}</td>
              <td>${escapeHtml(consText)}</td>
              <td><a href="${links.booking}" target="_blank" rel="noopener noreferrer">Search ↗</a></td>
            </tr>
          `;
        }).join("")}
      </tbody>
    </table>
  `;

  container.classList.remove("hidden");
  tableWrap.classList.remove("hidden");
}

async function askHotelAgent() {
  const questionEl = document.getElementById("hotelQuestion");
  const btn = document.getElementById("hotelSubmitBtn");
  const skel = document.getElementById("hotelSkeleton");

  const area = document.getElementById("hotelArea").value;
  const accommodationType = document.getElementById("hotelType").value;
  const budget = document.getElementById("hotelBudget").value;
  const guests = document.getElementById("hotelGuests").value;

  let question = questionEl.value.trim();
  if (!question) {
    question = `Compare ${accommodationType === "All" ? "hotels, hostels and serviced apartments" : accommodationType + " options"} in ${area === "Any" ? "suitable Bengaluru neighbourhoods" : area} for ${guests} on a ${budget} budget.`;
    questionEl.value = question;
  }

  btn.disabled = true;
  document.getElementById("hotelEmptyState").classList.add("hidden");
  document.getElementById("hotelOutput").classList.add("hidden");
  document.getElementById("hotelComparisons").classList.add("hidden");
  document.getElementById("hotelCompareTableWrap").classList.add("hidden");
  skel.classList.remove("hidden");
  setStatus("hotelStatus", "loading", "Hotel Agent is comparing neighbourhoods, pros/cons & stay types...", true);

  try {
    const response = await fetch("/api/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent: "hotel",
        question,
        options: { area, accommodationType, budget, guests, language: activeLanguage }
      })
    });

    const data = await safeReadJson(response);
    if (response.status === 401) {
      window.location.replace("/");
      return;
    }
    if (!response.ok) throw new Error(data.error || `Request failed (HTTP ${response.status}).`);

    renderHotelComparisons(data.comparisons || []);
    const outEl = document.getElementById("hotelOutput");
    outEl.innerHTML = renderSafeMarkdown(data.answer);
    outEl.classList.remove("hidden");

    setStatus(
      "hotelStatus",
      "success",
      `Comparison ready${data.modelUsed ? ` (${data.modelUsed})` : ""}. Always verify live rates & room availability via the linked search sites.`
    );
  } catch (error) {
    setStatus("hotelStatus", "error", error.message || "Could not reach Hotel Agent.");
  } finally {
    skel.classList.add("hidden");
    btn.disabled = false;
  }
}

// =========================================================
// 7. Mandi Agent Market Intelligence
// =========================================================
function quickMandi(commodity, state, market = "") {
  document.getElementById("mandiCommodity").value = commodity;
  document.getElementById("mandiState").value = state;
  document.getElementById("mandiMarket").value = market;
  loadMandi();
}

function clearMandiFilters() {
  document.getElementById("mandiCommodity").value = "";
  document.getElementById("mandiState").value = "";
  document.getElementById("mandiMarket").value = "";
  loadMandi();
}

function renderMandiStats(data) {
  const statsEl = document.getElementById("mandiStats");
  const s = data.summary || {};
  if (!data.records.length) {
    statsEl.classList.add("hidden");
    return;
  }

  const latestDate = (s.sampleDates && s.sampleDates[0]) || data.records[0]?.arrival_date_raw || "Unavailable";
  const avgText = s.hasPriceStats ? formatInrWithCurrency(s.averageModalPrice) : "N/A";
  const lowText = s.lowestMarket ? formatInrWithCurrency(s.lowestMarket.modal_price) : "N/A";
  const highText = s.highestMarket ? formatInrWithCurrency(s.highestMarket.modal_price) : "N/A";

  statsEl.innerHTML = `
    <div class="stat-card">
      <div class="stat-label">Records & Latest Date</div>
      <div class="stat-value">${data.records.length} · ${escapeHtml(latestDate)}</div>
      <div class="stat-sub">Unit: ${escapeHtml(data.unit || "₹ / Quintal (100 kg)")}</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Avg Modal Price</div>
      <div class="stat-value">${avgText}</div>
      <div class="stat-sub">${s.recentCount || 0} recent / ${s.outdatedCount || 0} outdated</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Lowest Modal Market</div>
      <div class="stat-value" style="color:#6ee7b7;">${lowText}</div>
      <div class="stat-sub">${escapeHtml(s.lowestMarket ? `${s.lowestMarket.market} (${s.lowestMarket.commodity})` : "N/A")}</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Highest Modal Market</div>
      <div class="stat-value" style="color:#fcd34d;">${highText}</div>
      <div class="stat-sub">${escapeHtml(s.highestMarket ? `${s.highestMarket.market} (${s.highestMarket.commodity})` : "N/A")}</div>
    </div>
  `;
  statsEl.classList.remove("hidden");
}

function renderMandiBarChart(records) {
  const host = document.getElementById("mandiBarChart");
  const valid = records.filter(r => r.modal_price_num !== null && r.modal_price_num > 0).slice(0, 7);
  if (!valid.length) {
    host.innerHTML = `<p class="disclaimer">No numeric modal price data available to plot.</p>`;
    return;
  }

  const maxVal = Math.max(...valid.map(r => r.max_price_num || r.modal_price_num));
  const rowH = 34;
  const height = valid.length * rowH + 26;
  const leftW = 148;
  const barAreaW = 290;

  let svg = `<svg class="chart-svg" viewBox="0 0 520 ${height}" role="img" aria-label="Market modal price comparison chart">`;
  valid.forEach((r, i) => {
    const y = i * rowH + 10;
    const label = `${(r.market || "Market").slice(0, 18)}`;
    const modalW = Math.max(8, (r.modal_price_num / maxVal) * barAreaW);
    const minW = r.min_price_num ? (r.min_price_num / maxVal) * barAreaW : modalW;
    const maxW = r.max_price_num ? (r.max_price_num / maxVal) * barAreaW : modalW;

    svg += `
      <g>
        <title>${escapeHtml(r.market || "Market")}: Min ₹${r.min_price_num ?? "?"}, Modal ₹${r.modal_price_num}, Max ₹${r.max_price_num ?? "?"} / quintal</title>
        <text x="0" y="${y + 15}" fill="#cbd5e1" font-size="11" font-weight="600">${escapeHtml(label)}</text>
        <rect x="${leftW}" y="${y + 4}" width="${maxW.toFixed(1)}" height="16" rx="4" fill="rgba(139,92,246,0.22)"></rect>
        <rect x="${leftW}" y="${y + 4}" width="${modalW.toFixed(1)}" height="16" rx="4" fill="url(#b360Grad)"></rect>
        <line x1="${(leftW + minW).toFixed(1)}" y1="${y + 2}" x2="${(leftW + minW).toFixed(1)}" y2="${y + 22}" stroke="#2dd4bf" stroke-width="2"></line>
        <text x="${leftW + barAreaW + 8}" y="${y + 15}" fill="#f8fafc" font-size="11" font-weight="700">₹${r.modal_price_num.toLocaleString("en-IN")}</text>
      </g>
    `;
  });
  svg += `
    <defs>
      <linearGradient id="b360Grad" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#8b5cf6"></stop>
        <stop offset="100%" stop-color="#14b8a6"></stop>
      </linearGradient>
    </defs>
  </svg>
  <div style="display:flex; gap:14px; flex-wrap:wrap; font-size:0.76rem; color:#94a3b8; margin-top:8px;">
    <span><strong style="color:#2dd4bf;">|</strong> Min price</span>
    <span><strong style="color:#a78bfa;">■</strong> Modal price</span>
    <span><strong style="color:rgba(167,139,250,0.6);">■</strong> Max price range</span>
  </div>`;
  host.innerHTML = svg;
}

function sortAndRenderMandi() {
  if (!loadedMandiRecords.length) return;
  const mode = document.getElementById("mandiSort")?.value || "default";
  const list = [...loadedMandiRecords];
  if (mode === "modal-asc") {
    list.sort((a, b) => (a.modal_price_num ?? Infinity) - (b.modal_price_num ?? Infinity));
  } else if (mode === "modal-desc") {
    list.sort((a, b) => (b.modal_price_num ?? -1) - (a.modal_price_num ?? -1));
  }
  renderMandiBarChart(list);
  renderCommodityCards(list);
  renderMandiTable(list);
}

function renderMandiTrend(records) {
  const badge = document.getElementById("mandiTrendBadge");
  const box = document.getElementById("mandiTrendBox");
  const dated = records.filter(r => r.arrival_date_raw && r.modal_price_num !== null);
  const byDate = new Map();

  dated.forEach(r => {
    const key = r.arrival_date_raw;
    if (!byDate.has(key)) byDate.set(key, []);
    byDate.get(key).push(r.modal_price_num);
  });

  if (byDate.size < 2) {
    badge.className = "pill pill-warn";
    badge.textContent = "Single-Day Snapshot";
    box.innerHTML = `
      <div class="empty-state" style="margin:0; padding:18px 14px;">
        <strong>Multi-day price trend unavailable</strong>
        This government dataset snapshot contains ${byDate.size === 1 ? "only 1 arrival date" : "no dated multi-day series"}. We never fabricate historical trend lines.
      </div>
    `;
    return;
  }

  badge.className = "pill pill-live";
  badge.textContent = `${byDate.size} Dates Available`;
  const points = Array.from(byDate.entries()).map(([date, nums]) => ({
    date,
    avg: Math.round(nums.reduce((a, b) => a + b, 0) / nums.length)
  }));
  const minAvg = Math.min(...points.map(p => p.avg));
  const maxAvg = Math.max(...points.map(p => p.avg));
  const span = Math.max(1, maxAvg - minAvg);

  const coords = points.map((p, idx) => {
    const x = 24 + (idx / Math.max(1, points.length - 1)) * 270;
    const y = 95 - ((p.avg - minAvg) / span) * 70;
    return { ...p, x, y };
  });

  const polylinePts = coords.map(c => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  box.innerHTML = `
    <svg class="chart-svg" viewBox="0 0 320 120" role="img" aria-label="Average modal price across returned dates">
      <polyline fill="none" stroke="#2dd4bf" stroke-width="3" points="${polylinePts}"></polyline>
      ${coords.map(c => `
        <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="4" fill="#a78bfa"></circle>
        <text x="${c.x.toFixed(1)}" y="114" text-anchor="middle" fill="#94a3b8" font-size="9">${escapeHtml(c.date.slice(0, 5))}</text>
      `).join("")}
    </svg>
    <p class="disclaimer" style="margin:6px 0 0;">Average modal price across ${points.length} dates returned in this query.</p>
  `;
}

function renderCommodityCards(records) {
  const host = document.getElementById("mandiCommodityCards");
  const top = records.slice(0, 4);
  if (!top.length) {
    host.classList.add("hidden");
    return;
  }

  host.innerHTML = top.map(r => `
    <div class="commodity-card">
      <div style="display:flex; justify-content:space-between; gap:8px; margin-bottom:6px;">
        <strong>${escapeHtml(r.commodity || "Commodity")}</strong>
        <span class="pill ${r.freshness === "recent" ? "pill-live" : "pill-warn"}">${escapeHtml(r.arrival_date_raw || "No date")}</span>
      </div>
      <div style="font-size:0.82rem; color:#94a3b8;">${escapeHtml(r.market || "")}, ${escapeHtml(r.state || "")}</div>
      <div style="font-size:1.12rem; font-weight:700; margin:8px 0 4px;">${r.modal_price_num !== null ? formatInrWithCurrency(r.modal_price_num) : "N/A"}</div>
      <div style="font-size:0.78rem; color:#cbd5e1;">Range: ₹${r.min_price_num ?? "?"} – ₹${r.max_price_num ?? "?"} / quintal</div>
    </div>
  `).join("");
  host.classList.remove("hidden");
}

function populateMarketCompare(records) {
  const box = document.getElementById("mandiCompareBox");
  const selA = document.getElementById("compareMarketA");
  const selB = document.getElementById("compareMarketB");

  if (records.length < 2) {
    box.classList.add("hidden");
    return;
  }

  selA.innerHTML = "";
  selB.innerHTML = "";
  records.forEach((rec, idx) => {
    const label = `${rec.market || "Market"} — ${rec.commodity || "Crop"} (₹${rec.modal_price || "?"} · ${rec.arrival_date_raw || "No date"})`;
    selA.add(new Option(label, String(idx)));
    selB.add(new Option(label, String(idx)));
  });

  selA.selectedIndex = 0;
  selB.selectedIndex = Math.min(1, records.length - 1);
  box.classList.remove("hidden");
  renderMarketComparison();
}

function renderMarketComparison() {
  const idxA = Number(document.getElementById("compareMarketA").value || 0);
  const idxB = Number(document.getElementById("compareMarketB").value || 0);
  const resEl = document.getElementById("compareResult");
  const recA = loadedMandiRecords[idxA];
  const recB = loadedMandiRecords[idxB];
  if (!recA || !recB) return;

  const pA = recA.modal_price_num;
  const pB = recB.modal_price_num;
  if (pA === null || pB === null) {
    resEl.innerHTML = `<div class="stat-label">Comparison</div><div class="stat-sub">Missing modal price.</div>`;
    return;
  }

  const diff = pB - pA;
  const pct = pA > 0 ? ((diff / pA) * 100).toFixed(1) : "0.0";
  const sign = diff > 0 ? "+" : "";
  resEl.innerHTML = `
    <div class="stat-label">Modal Price Spread (B vs A)</div>
    <div class="stat-value">${sign}₹${diff.toLocaleString("en-IN")} / q (${sign}${pct}%)</div>
    <div class="stat-sub">${escapeHtml(recA.commodity || "")} (${escapeHtml(recA.arrival_date_raw || "?")}) vs ${escapeHtml(recB.commodity || "")} (${escapeHtml(recB.arrival_date_raw || "?")})</div>
  `;
}

function renderMandiTable(records) {
  const wrap = document.getElementById("mandiTableWrap");
  const tbody = document.getElementById("mandiTableBody");
  tbody.innerHTML = "";
  if (!records.length) {
    wrap.classList.add("hidden");
    return;
  }

  records.forEach(r => {
    const badgeClass = r.freshness === "recent" ? "pill-live" : (r.freshness === "outdated" ? "pill-warn" : "pill-danger");
    const badgeText = r.freshness === "recent"
      ? (r.age_days === 0 ? "Today" : `${r.age_days}d ago`)
      : (r.freshness === "outdated" ? `Outdated (${r.age_days}d)` : "Date unknown");

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><strong>${escapeHtml(r.commodity || "—")}</strong></td>
      <td>${escapeHtml(r.market || "—")}</td>
      <td>${escapeHtml([r.district, r.state].filter(Boolean).join(", ") || "—")}</td>
      <td>${escapeHtml([r.variety, r.grade].filter(Boolean).join(" · ") || "—")}</td>
      <td>${r.min_price_num !== null ? "₹" + r.min_price_num.toLocaleString("en-IN") : "N/A"}</td>
      <td><strong>${r.modal_price_num !== null ? formatInrWithCurrency(r.modal_price_num) : "N/A"}</strong></td>
      <td>${r.max_price_num !== null ? "₹" + r.max_price_num.toLocaleString("en-IN") : "N/A"}</td>
      <td>${escapeHtml(r.arrival_date_raw || "Unavailable")}</td>
      <td><span class="pill ${badgeClass}">${escapeHtml(badgeText)}</span></td>
    `;
    tbody.appendChild(tr);
  });
  wrap.classList.remove("hidden");
}

async function loadMandi() {
  window.__mandiLoadedOnce = true;
  const btn = document.getElementById("mandiFetchBtn");
  const badge = document.getElementById("mandiLiveBadge");

  const commodity = document.getElementById("mandiCommodity").value.trim();
  const state = document.getElementById("mandiState").value.trim();
  const market = document.getElementById("mandiMarket").value.trim();

  const params = new URLSearchParams();
  if (commodity) params.set("commodity", commodity);
  if (state) params.set("state", state);
  if (market) params.set("market", market);
  params.set("limit", "50");

  btn.disabled = true;
  document.getElementById("mandiEmptyState").classList.add("hidden");
  ["mandiStats", "mandiVizGrid", "mandiCommodityCards", "mandiCompareBox", "mandiTableWrap"].forEach(id =>
    document.getElementById(id).classList.add("hidden")
  );
  setStatus("mandiStatus", "loading", "Fetching live agricultural prices from data.gov.in...", true);

  try {
    const response = await fetch(`/api/mandi?${params.toString()}`);
    const data = await safeReadJson(response);
    if (response.status === 401) {
      window.location.replace("/");
      return;
    }
    if (!response.ok) {
      badge.className = "pill pill-danger";
      badge.textContent = "Error";
      throw new Error(data.error || `Mandi request failed (HTTP ${response.status}).`);
    }

    if (!data.isLive) {
      badge.className = "pill pill-warn";
      badge.textContent = data.missingConfig ? "Server Config Needed" : "Unavailable";
      setStatus("mandiStatus", "warn", data.message || "Mandi dataset is currently unavailable.");
      return;
    }

    loadedMandiRecords = Array.isArray(data.records) ? data.records : [];
    if (!loadedMandiRecords.length) {
      badge.className = "pill pill-warn";
      badge.textContent = "0 Matches";
      setStatus("mandiStatus", "warn", data.message || "Connected to data.gov.in, but no records matched your filters.");
      return;
    }

    const outdatedCount = data.summary?.outdatedCount || 0;
    badge.className = outdatedCount === loadedMandiRecords.length ? "pill pill-warn" : "pill pill-live";
    badge.textContent = outdatedCount === loadedMandiRecords.length ? "Live (Outdated Dates)" : "Live Dataset";

    setStatus(
      "mandiStatus",
      outdatedCount > 0 ? "warn" : "success",
      `${data.message}${outdatedCount > 0 ? ` Note: ${outdatedCount} record(s) are older than 3 days.` : ""}`
    );

    renderMandiStats(data);
    renderMandiBarChart(loadedMandiRecords);
    renderMandiTrend(loadedMandiRecords);
    document.getElementById("mandiVizGrid").classList.remove("hidden");
    renderCommodityCards(loadedMandiRecords);
    populateMarketCompare(loadedMandiRecords);
    renderMandiTable(loadedMandiRecords);
  } catch (error) {
    badge.className = "pill pill-danger";
    badge.textContent = "Connection Error";
    setStatus("mandiStatus", "error", "Could not load mandi data: " + error.message);
  } finally {
    btn.disabled = false;
  }
}

// =========================================================
// 8. Keyboard Navigation & Initial Render
// =========================================================
document.getElementById("tripQuestion").addEventListener("keydown", e => {
  if (e.key === "Enter") askTripAgent();
});
document.getElementById("hotelQuestion").addEventListener("keydown", e => {
  if (e.key === "Enter") askHotelAgent();
});
["mandiCommodity", "mandiState", "mandiMarket"].forEach(id => {
  document.getElementById(id).addEventListener("keydown", e => {
    if (e.key === "Enter") loadMandi();
  });
});

document.querySelectorAll(".agent-card").forEach(card => {
  card.addEventListener("keydown", e => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      card.click();
    }
  });
});

const tabButtons = Array.from(document.querySelectorAll('.nav-tab[role="tab"]'));
tabButtons.forEach((tab, idx) => {
  tab.addEventListener("keydown", e => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const nextIdx = e.key === "ArrowRight"
        ? (idx + 1) % tabButtons.length
        : (idx - 1 + tabButtons.length) % tabButtons.length;
      tabButtons[nextIdx].focus();
      tabButtons[nextIdx].click();
    }
  });
});

document.addEventListener("click", e => {
  const focusTarget = e.target.closest("[data-focus-place]");
  if (focusTarget) {
    focusPlaceOnMap(focusTarget.getAttribute("data-focus-place"));
    return;
  }
  const planTarget = e.target.closest("[data-plan-place]");
  if (planTarget) {
    planAroundPlace(planTarget.getAttribute("data-plan-place"));
  }
});

async function initAuthSession() {
  const badge = document.getElementById("userBadge");
  try {
    const resp = await fetch("/api/auth/session", { credentials: "same-origin" });
    if (resp.status === 401) {
      window.location.replace("/");
      return;
    }
    const data = await safeReadJson(resp);
    if (data?.authenticated && data?.user && badge) {
      const label = data.user.fullName || data.user.email || "Signed in";
      badge.textContent = `● ${label}`;
      badge.title = data.user.email || "Authenticated session";
    }
  } catch {
    // Keep UI stable on transient network hiccup
  }
}

async function logoutUser() {
  const btn = document.getElementById("logoutBtn");
  if (btn) btn.disabled = true;
  try {
    await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
  } finally {
    window.location.replace("/");
  }
}

// Initialize Homepage & Map
initAuthSession();
renderFeaturedDestinations();
selectDiscoveryVibe("morning", document.querySelector("#vibeChips .chip"));
renderBaseMarkers("all");
refreshSavedTripsDropdown();
