/**
 * journey.ts — route fetching + instruction synthesis for PFVB's guided
 * journey mode (turn-by-turn in-app guidance).
 *
 * Data sources (free, key-less, no signup):
 *   - Geocoding: Nominatim (OpenStreetMap) — "city railway station" → lat/lon
 *   - Routing:   OSRM community servers — real route geometry, distances,
 *                durations, and maneuver steps
 *
 * HONEST SCOPE: this is OpenStreetMap routing, not Google's — excellent for
 * walking/driving demos, no transit itineraries (transit users get a Google
 * Maps handoff from the Travel page instead). Free community endpoints are
 * rate-limited; fine for a single user's journey, not for heavy fleet use.
 */

export interface GeoPoint {
  lat: number;
  lon: number;
}

export interface GeocodeResult extends GeoPoint {
  label: string;
}

export interface JourneyStep {
  /** Human instruction, e.g. "Turn left onto MG Road, then 300 m". */
  instruction: string;
  name: string;
  distance: number; // meters for this step
  lat: number;
  lon: number;
  maneuver: string;
}

export interface JourneyRoute {
  distance: number; // meters total
  duration: number; // seconds total
  steps: JourneyStep[];
  profile: "walking" | "driving";
}

const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";

export async function geocodeDestination(query: string): Promise<GeocodeResult> {
  const url =
    `${NOMINATIM_URL}?q=${encodeURIComponent(query)}` +
    `&format=json&limit=1&countrycodes=in&accept-language=en`;
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Could not search for that place (${res.status}).`);
  const data = (await res.json()) as Array<{ lat: string; lon: string; display_name: string }>;
  if (!data.length) throw new Error(`Could not find "${query}". Try a landmark name.`);
  const first = data[0];
  return {
    lat: parseFloat(first.lat),
    lon: parseFloat(first.lon),
    label: first.display_name.split(",").slice(0, 3).join(", "),
  };
}

/** Synthesise a spoken instruction from OSRM maneuver data. */
function buildInstruction(
  type: string,
  modifier: string | undefined,
  name: string,
  distance: number,
  hindi: boolean
): string {
  const onto = name ? (hindi ? " पर" : ` onto ${name}`) : hindi ? "" : "";
  const distHindi =
    distance >= 1000
      ? `${(distance / 1000).toFixed(1)} किलोमीटर`
      : `${Math.round(distance / 10) * 10} मीटर`;
  const distEng =
    distance >= 1000
      ? `${(distance / 1000).toFixed(1)} kilometres`
      : `${Math.round(distance / 10) * 10} metres`;

  switch (type) {
    case "depart":
      return hindi
        ? `शुरू करें${onto} — ${distHindi} तक सीधे चलें।`
        : `Start${onto} — continue ${distEng}.`;
    case "turn":
      if (modifier === "left") return hindi ? `बाएं मुड़ें${onto} — ${distHindi}।` : `Turn left${onto} — ${distEng}.`;
      if (modifier === "right") return hindi ? `दाएं मुड़ें${onto} — ${distHindi}।` : `Turn right${onto} — ${distEng}.`;
      if (modifier === "straight") return hindi ? `सीधे चलते रहें — ${distHindi}।` : `Continue straight — ${distEng}.`;
      return hindi ? `${modifier ?? "मुड़ें"}${onto} — ${distHindi}।` : `Take the ${modifier ?? "turn"}${onto} — ${distEng}.`;
    case "end of road":
      return hindi
        ? `सड़क के अंत पर ${modifier === "left" ? "बाएं" : modifier === "right" ? "दाएं" : ""} मुड़ें${onto} — ${distHindi}।`
        : `At the end of the road, turn ${modifier ?? "right"}${onto} — ${distEng}.`;
    case "roundabout":
      return hindi ? `गोल चक्कर से निकलें${onto} — ${distHindi}।` : `At the roundabout, exit${onto} — ${distEng}.`;
    case "new name":
      return hindi ? `सीधे चलते रहें${onto} — ${distHindi}।` : `Continue${onto} — ${distEng}.`;
    case "merge":
      return hindi ? `सड़क में शामिल हों${onto} — ${distHindi}।` : `Merge${onto} — ${distEng}.`;
    case "fork":
      return hindi
        ? `फोर्क में ${modifier === "left" ? "बाएं" : "दाएं"} जाएं${onto} — ${distHindi}।`
        : `At the fork, keep ${modifier ?? "right"}${onto} — ${distEng}.`;
    case "arrive":
      return hindi ? "मंज़िल पहुंच गए।" : "You have arrived at your destination.";
    default:
      return hindi ? `आगे बढ़ें — ${distHindi}।` : `Continue — ${distEng}.`;
  }
}

/** Fetch a route; profile picks the right free OSRM server per travel mode. */
export async function fetchRoute(
  mode: "walking" | "driving",
  from: GeoPoint,
  to: GeoPoint,
  hindi: boolean
): Promise<JourneyRoute> {
  const server =
    mode === "walking"
      ? "https://routing.openstreetmap.de/routed-foot/route/v1/foot"
      : "https://router.project-osrm.org/route/v1/driving";
  const url =
    `${server}/${from.lon},${from.lat};${to.lon},${to.lat}` +
    `?overview=false&alternatives=false&steps=true`;

  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Routing service error (${res.status}). Try again.`);
  const json = await res.json();
  const route = json?.routes?.[0];
  if (!route) throw new Error("No route found between these points.");

  const steps: JourneyStep[] = [];
  for (const leg of route.legs ?? []) {
    for (const step of leg.steps ?? []) {
      const type = step.maneuver?.type ?? "continue";
      const stepName = step.name ?? "";
      steps.push({
        instruction: buildInstruction(
          type,
          step.maneuver?.modifier,
          stepName,
          step.distance ?? 0,
          hindi
        ),
        name: stepName,
        distance: step.distance ?? 0,
        lat: step.maneuver?.location?.[1] ?? from.lat,
        lon: step.maneuver?.location?.[0] ?? from.lon,
        maneuver: type,
      });
    }
  }
  if (!steps.length) throw new Error("Route came back without steps. Try again.");

  return {
    distance: route.distance ?? 0,
    duration: route.duration ?? 0,
    steps,
    profile: mode,
  };
}

/** Haversine distance in meters. */
export function distanceMeters(a: GeoPoint, b: GeoPoint): number {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Remaining distance to destination given the current nearest step index. */
export function remainingDistance(
  route: JourneyRoute,
  nearestIndex: number
): number {
  let remaining = 0;
  for (let i = nearestIndex; i < route.steps.length; i++) {
    remaining += route.steps[i].distance;
  }
  return remaining;
}
