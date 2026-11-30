"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { BwIcon } from "@/components/icons/BwIcon";

import { deliver } from "@/lib/deliver";

/**
 * /weather — accessible weather for blind (spoken) and Deaf (big visual
 * card) users. Uses Open-Meteo's free, key-less API with device location.
 * Adds practical advice: "carry an umbrella", "very hot — drink water".
 */

interface WeatherData {
  temp: number;
  feels: number;
  code: number;
  wind: number;
  precipProb: number;
}

const CODE_MAP: Record<number, { text: string; advice: string }> = {
  0: { text: "Clear sky", advice: "Sunglasses help in bright sun." },
  1: { text: "Mostly clear", advice: "Good weather to go out." },
  2: { text: "Partly cloudy", advice: "Fine weather to go out." },
  3: { text: "Overcast", advice: "Cloudy — carry a light layer." },
  45: { text: "Fog", advice: "Poor visibility — travel carefully." },
  48: { text: "Fog", advice: "Poor visibility — travel carefully." },
  51: { text: "Light drizzle", advice: "Carry an umbrella." },
  53: { text: "Drizzle", advice: "Carry an umbrella." },
  55: { text: "Heavy drizzle", advice: "Carry an umbrella." },
  61: { text: "Light rain", advice: "Take an umbrella." },
  63: { text: "Rain", advice: "Take an umbrella. Paths may be slippery." },
  65: { text: "Heavy rain", advice: "Avoid going out unless necessary." },
  71: { text: "Light snow", advice: "Wear warm clothes." },
  73: { text: "Snow", advice: "Wear warm clothes. Paths slippery." },
  75: { text: "Heavy snow", advice: "Stay indoors if possible." },
  80: { text: "Rain showers", advice: "Take an umbrella." },
  81: { text: "Rain showers", advice: "Take an umbrella." },
  82: { text: "Violent showers", advice: "Avoid going out." },
  95: { text: "Thunderstorm", advice: "Stay indoors. Do not stand under trees." },
  96: { text: "Thunderstorm with hail", advice: "Stay indoors." },
  99: { text: "Severe thunderstorm", advice: "Stay indoors." },
};

function describe(code: number): { text: string; advice: string } {
  return CODE_MAP[code] ?? { text: "Weather", advice: "" };
}

export default function WeatherPage() {
  const [data, setData] = useState<WeatherData | null>(null);
  const [place, setPlace] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = useCallback(() => {
    setLoading(true);
    setError(null);
    if (!navigator.geolocation) {
      setError("Location is not available on this device.");
      setLoading(false);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const { latitude, longitude } = pos.coords;
          const url =
            `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}` +
            `&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m` +
            `&daily=precipitation_probability_max&timezone=auto`;
          const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
          if (!res.ok) throw new Error(`Weather service error ${res.status}`);
          const json = await res.json();
          const data: WeatherData = {
            temp: Math.round(json.current.temperature_2m),
            feels: Math.round(json.current.apparent_temperature),
            code: json.current.weather_code,
            wind: Math.round(json.current.wind_speed_10m),
            precipProb: json.daily?.precipitation_probability_max?.[0] ?? 0,
          };
          setData(data);
          setPlace(
            json.timezone?.split("/")[1]?.replace(/_/g, " ") ?? "your area"
          );

          // Spoken + multi-channel delivery (blind users hear it, Deaf
          // users see the big card and feel the vibration).
          const info = describe(data.code);
          const spoken =
            `Weather in ${place ?? "your area"}: ${info.text}. ` +
            `${data.temp} degrees, feels like ${data.feels}. ` +
            (data.precipProb >= 50
              ? `${data.precipProb} percent chance of rain today. `
              : "") +
            info.advice;
          deliver({ title: info.text, speakText: spoken, kind: data.code >= 95 ? "warning" : "info" });
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setLoading(false);
        }
      },
      () => {
        setError("Could not get your location. Allow location permission.");
        setLoading(false);
      },
      { timeout: 10000 }
    );
  }, [place]);

  const info = data ? describe(data.code) : null;

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Weather</h1>
      </header>

      <div className="vb-panel">
        <p className="vb-hint">
          Today&apos;s weather at your location — spoken aloud for blind users, shown
          as a big card for Deaf users, plus practical advice (umbrella, heat,
          storms). Weather data: Open-Meteo (free, no account).
        </p>

        <button
          type="button"
          className="btn-primary"
          style={{ width: "100%", minHeight: 64 }}
          onClick={check}
          disabled={loading}
        >
          {loading ? (
            "Checking…"
          ) : (
            <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
              <BwIcon name="thermometer" size={18} style={{ marginRight: 8 }} /> Check weather at my location
            </span>
          )}
        </button>

        {error && <div className="vb-answer-box vb-warn" role="alert">{error}</div>}

        {data && info && (
          <div className="weather-card" aria-live="polite">
            <p className="weather-temp">{data.temp}°C</p>
            <p className="weather-main">{info.text}</p>
            <p className="weather-detail">
              Feels like {data.feels}°C · Wind {data.wind} km/h · Rain chance{" "}
              {data.precipProb}%
            </p>
            {info.advice && (
              <p className="weather-advice">
                <BwIcon name="lightbulb" size={16} style={{ marginRight: 6 }} />
                {info.advice}
              </p>
            )}
            {data.temp >= 40 && (
              <p className="weather-advice">
                <BwIcon name="lightbulb" size={16} style={{ marginRight: 6 }} />
                Very hot — drink water often, avoid noon sun.
              </p>
            )}
            {data.temp <= 10 && (
              <p className="weather-advice">
                <BwIcon name="lightbulb" size={16} style={{ marginRight: 6 }} />
                Very cold — wear warm layers.
              </p>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
