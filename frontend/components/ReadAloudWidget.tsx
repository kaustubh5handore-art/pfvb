"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { useSettings } from "@/lib/settings";
import { BwIcon } from "@/components/icons/BwIcon";

/**
 * Floating read-aloud control (Accessibility Center optional feature).
 * Reads the page's main content aloud through the browser's speech
 * synthesis, using the user's chosen voice and speed from the same
 * settings store as everything else. Escape stops it; so does leaving
 * the page. Only rendered when the user enables it in settings.
 */
export default function ReadAloudWidget() {
  const [settings] = useSettings();
  const [speaking, setSpeaking] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const queueRef = useRef<SpeechSynthesisUtterance[]>([]);

  const stop = useCallback(() => {
    window.speechSynthesis?.cancel();
    queueRef.current = [];
    setSpeaking(false);
  }, []);

  useEffect(() => {
    if (!settings.readAloud) {
      stop();
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") stop();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      stop();
    };
  }, [settings.readAloud, stop]);

  if (!settings.readAloud || typeof window === "undefined" || !("speechSynthesis" in window)) {
    return null;
  }

  const readPage = () => {
    const mainText = document.querySelector("main")?.innerText?.trim();
    if (!mainText) {
      setAnnouncement("Nothing to read on this page.");
      return;
    }
    stop();
    // Chunk by sentence so long pages speak reliably and can be stopped fast.
    const chunks =
      mainText
        .replace(/\s+/g, " ")
        .split(/(?<=[.!?।])\s+/)
        .reduce<string[]>((acc, sentence) => {
          const last = acc[acc.length - 1];
          if (last && (last + " " + sentence).length < 220) {
            acc[acc.length - 1] = last + " " + sentence;
          } else {
            acc.push(sentence);
          }
          return acc;
        }, [])
        .filter(Boolean) ?? [];

    queueRef.current = chunks.map((text, index) => {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = settings.speechRate;
      if (settings.voiceURI) {
        const voice = window.speechSynthesis.getVoices().find((v) => v.voiceURI === settings.voiceURI);
        if (voice) utterance.voice = voice;
      }
      if (index === chunks.length - 1) {
        utterance.onend = () => setSpeaking(false);
      }
      return utterance;
    });
    queueRef.current.forEach((u) => window.speechSynthesis.speak(u));
    setSpeaking(true);
    setAnnouncement("Reading the page aloud.");
  };

  return (
    <div className="readaloud" role="region" aria-label="Read aloud">
      <button
        type="button"
        className={`readaloud-btn ${speaking ? "readaloud-active" : ""}`}
        onClick={speaking ? stop : readPage}
        aria-label={speaking ? "Stop reading aloud" : "Read this page aloud"}
        title={speaking ? "Stop reading (Esc)" : "Read this page aloud"}
      >
        {speaking ? (
          <span style={{ display: "inline-flex", alignItems: "center" }}>
            <BwIcon name="stop" size={16} style={{ marginRight: 6 }} /> Stop
          </span>
        ) : (
          <span style={{ display: "inline-flex", alignItems: "center" }}>
            <BwIcon name="volume" size={16} style={{ marginRight: 6 }} /> Read aloud
          </span>
        )}
      </button>
      <span className="visually-hidden" role="status">
        {announcement}
      </span>
    </div>
  );
}
