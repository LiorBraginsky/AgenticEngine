/**
 * The Engine examples' weather lookup. The SERVER calls the free, keyless Open-Meteo APIs
 * (geocoding + forecast); the weather app itself never fetches (its CSP is default-src 'none').
 * Both replies are untrusted: size-capped, JSON-parsed and zod-parsed. Every request has a
 * timeout. Failures come back as a short human message, never a thrown error.
 * `fetch` is injected so tests never touch the network.
 */
import { z } from "zod";

export const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
export const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
export const DEFAULT_WEATHER_TIMEOUT_MS = 8000;
const MAX_REPLY_CHARS = 512 * 1024;

export type FetchLike = (input: string, init: { signal: AbortSignal; headers: Record<string, string> }) => Promise<Response>;

export const WeatherArgs = z
  .object({
    place: z.string().trim().min(1).max(100).optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
    days: z.number().int().min(1).max(7).optional(),
  })
  .refine((a) => (a.latitude === undefined) === (a.longitude === undefined), { message: "Give both latitude and longitude, or neither." })
  .refine((a) => a.place !== undefined || a.latitude !== undefined, { message: "Give a place, or a latitude and longitude." });
export type WeatherArgs = z.infer<typeof WeatherArgs>;

const short = z.string().max(200);
const GeocodingReply = z.object({
  results: z
    .array(
      z.object({
        name: short,
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
        country: short.optional(),
        admin1: short.optional(),
      }),
    )
    .max(10)
    .optional(),
});

const num = z.number().finite();
const ForecastReply = z.object({
  timezone: short.optional(),
  current_units: z.object({ temperature_2m: z.string().max(10).optional(), wind_speed_10m: z.string().max(10).optional() }).optional(),
  current: z.object({
    time: short,
    temperature_2m: num,
    apparent_temperature: num,
    weather_code: z.number().int().min(0).max(99),
    wind_speed_10m: num,
    relative_humidity_2m: num,
  }),
  daily: z.object({
    time: z.array(short).max(16),
    weather_code: z.array(z.number().int().min(0).max(99).nullable()).max(16),
    temperature_2m_max: z.array(num.nullable()).max(16),
    temperature_2m_min: z.array(num.nullable()).max(16),
    precipitation_probability_max: z.array(num.nullable()).max(16),
  }),
});

export type WeatherDay = { date: string; weather_code: number | null; max: number | null; min: number | null; precipitation_probability: number | null };
export type WeatherReport = {
  place: string;
  latitude: number;
  longitude: number;
  timezone: string | null;
  units: { temperature: string; wind: string };
  current: { time: string; temperature: number; apparent_temperature: number; weather_code: number; wind_speed: number; humidity: number };
  daily: WeatherDay[];
};
export type WeatherOutcome = { ok: true; report: WeatherReport } | { ok: false; message: string };

/** WMO weather interpretation codes → a short label (also mirrored in apps/weather.html). */
export function weatherLabel(code: number): string {
  if (code === 0) return "Clear sky";
  if (code <= 2) return "Partly cloudy";
  if (code === 3) return "Overcast";
  if (code === 45 || code === 48) return "Fog";
  if (code >= 51 && code <= 57) return "Drizzle";
  if (code >= 61 && code <= 67) return "Rain";
  if (code >= 71 && code <= 77) return "Snow";
  if (code >= 80 && code <= 82) return "Rain showers";
  if (code === 85 || code === 86) return "Snow showers";
  if (code >= 95) return "Thunderstorm";
  return "Unknown";
}

class UpstreamError extends Error {}

async function getJson(fetchFn: FetchLike, url: URL, timeoutMs: number): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchFn(url.toString(), { signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json" } });
  } catch (err: unknown) {
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError" || name === "AbortError") throw new UpstreamError("The weather service did not answer in time.");
    throw new UpstreamError("Could not reach the weather service.");
  }
  if (!res.ok) throw new UpstreamError(`The weather service returned an error (HTTP ${res.status}).`);
  let text: string;
  try {
    text = await res.text();
  } catch {
    throw new UpstreamError("The weather service did not answer in time.");
  }
  if (text.length > MAX_REPLY_CHARS) throw new UpstreamError("The weather service sent an unexpected reply.");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new UpstreamError("The weather service sent an unreadable reply.");
  }
}

export async function lookupWeather(args: WeatherArgs, fetchFn: FetchLike, timeoutMs = DEFAULT_WEATHER_TIMEOUT_MS): Promise<WeatherOutcome> {
  try {
    let place: string;
    let latitude: number;
    let longitude: number;
    if (args.latitude !== undefined && args.longitude !== undefined) {
      latitude = args.latitude;
      longitude = args.longitude;
      place = args.place ?? `${latitude.toFixed(2)}, ${longitude.toFixed(2)}`;
    } else {
      const geo = new URL(GEOCODING_URL);
      geo.search = new URLSearchParams({ name: args.place ?? "", count: "1", language: "en", format: "json" }).toString();
      const parsed = GeocodingReply.safeParse(await getJson(fetchFn, geo, timeoutMs));
      if (!parsed.success) return { ok: false, message: "The weather service sent an unexpected reply." };
      const hit = parsed.data.results?.[0];
      if (!hit) return { ok: false, message: `No place called "${args.place ?? ""}" was found.` };
      latitude = hit.latitude;
      longitude = hit.longitude;
      place = [hit.name, hit.admin1, hit.country].filter((s) => s !== undefined && s.length > 0).join(", ");
    }
    const days = args.days ?? 3;
    const fc = new URL(FORECAST_URL);
    fc.search = new URLSearchParams({
      latitude: String(latitude),
      longitude: String(longitude),
      current: "temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m",
      daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
      timezone: "auto",
      forecast_days: String(days),
    }).toString();
    const parsed = ForecastReply.safeParse(await getJson(fetchFn, fc, timeoutMs));
    if (!parsed.success) return { ok: false, message: "The weather service sent an unexpected reply." };
    const f = parsed.data;
    const daily: WeatherDay[] = f.daily.time.slice(0, days).map((date, i) => ({
      date,
      weather_code: f.daily.weather_code[i] ?? null,
      max: f.daily.temperature_2m_max[i] ?? null,
      min: f.daily.temperature_2m_min[i] ?? null,
      precipitation_probability: f.daily.precipitation_probability_max[i] ?? null,
    }));
    return {
      ok: true,
      report: {
        place,
        latitude,
        longitude,
        timezone: f.timezone ?? null,
        units: { temperature: f.current_units?.temperature_2m ?? "°C", wind: f.current_units?.wind_speed_10m ?? "km/h" },
        current: {
          time: f.current.time,
          temperature: f.current.temperature_2m,
          apparent_temperature: f.current.apparent_temperature,
          weather_code: f.current.weather_code,
          wind_speed: f.current.wind_speed_10m,
          humidity: f.current.relative_humidity_2m,
        },
        daily,
      },
    };
  } catch (err: unknown) {
    if (err instanceof UpstreamError) return { ok: false, message: err.message };
    return { ok: false, message: "The weather lookup failed." };
  }
}
