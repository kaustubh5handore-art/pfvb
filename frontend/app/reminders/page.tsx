"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BwIcon } from "@/components/icons/BwIcon";

import { useSpeechInput } from "@/hooks/useSpeechInput";
import { useVoiceOutput } from "@/hooks/useVoiceOutput";
import { LANG_TO_LOCALE } from "@/lib/languageLocale";

/**
 * /reminders — a personal reminder assistant for users with cognitive
 * disabilities and elderly users. Reminders are typed or spoken, stored in
 * this browser's localStorage, and — while this page is open — fire a
 * spoken + vibrating banner when due.
 *
 * Honest limitation, shown in the UI: reminders fire only while this page
 * is open. A background-notification version is future work.
 */

const REMINDERS_KEY = "pfvb_reminders";

interface Reminder {
  id: string;
  title: string;
  due: string; // ISO from datetime-local
  fired: boolean;
}

function loadReminders(): Reminder[] {
  try {
    return JSON.parse(window.localStorage.getItem(REMINDERS_KEY) ?? "[]");
  } catch {
    return [];
  }
}

function persist(items: Reminder[]) {
  window.localStorage.setItem(REMINDERS_KEY, JSON.stringify(items));
}

export default function RemindersPage() {
  const [language, setLanguage] = useState<"hindi" | "english">("hindi");
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [dueAlert, setDueAlert] = useState<Reminder | null>(null);
  const { speak, unlockSpeech } = useVoiceOutput(language);
  const {
    transcript,
    listening,
    supported,
    start,
    stop,
  } = useSpeechInput(LANG_TO_LOCALE[language]);

  const remindersRef = useRef<Reminder[]>([]);
  remindersRef.current = reminders;

  useEffect(() => {
    setReminders(loadReminders());
    unlockSpeech();
  }, [unlockSpeech]);

  // Voice capture fills the title field.
  useEffect(() => {
    if (transcript) setTitle(transcript);
  }, [transcript]);

  const addReminder = useCallback(() => {
    if (!title.trim() || !due) return;
    const next: Reminder = {
      id: crypto.randomUUID(),
      title: title.trim(),
      due: new Date(due).toISOString(),
      fired: false,
    };
    const updated = [...loadReminders(), next].sort((a, b) => a.due.localeCompare(b.due));
    persist(updated);
    setReminders(updated);
    setTitle("");
    setDue("");
  }, [title, due]);

  // Due-check loop — fires each reminder once, spoken + vibrated.
  useEffect(() => {
    const interval = setInterval(() => {
      const now = Date.now();
      const items = remindersRef.current;
      const dueItem = items.find((r) => !r.fired && new Date(r.due).getTime() <= now);
      if (dueItem) {
        const updated = items.map((r) =>
          r.id === dueItem.id ? { ...r, fired: true } : r
        );
        persist(updated);
        setReminders(updated);
        setDueAlert(dueItem);
        if (typeof navigator !== "undefined" && navigator.vibrate) {
          navigator.vibrate([300, 100, 300]);
        }
        speak(`Reminder: ${dueItem.title}`, "warning");
      }
    }, 10000);
    return () => clearInterval(interval);
  }, [speak]);

  const removeReminder = useCallback((id: string) => {
    const updated = loadReminders().filter((r) => r.id !== id);
    persist(updated);
    setReminders(updated);
  }, []);

  const fmt = (iso: string) =>
    new Date(iso).toLocaleString(undefined, {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });

  const pending = reminders.filter((r) => !r.fired);
  const past = reminders.filter((r) => r.fired);

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Reminders</h1>
      </header>

      <div className="vb-panel">
        <p className="vb-hint">
          Set medicine, appointment, or task reminders by typing or speaking.
          They are saved in this browser. Reminders ring while this page is
          open — keep the tab open (even in the background) to hear them.
        </p>

        <div style={{ display: "flex", gap: "0.5rem", marginBottom: "0.5rem" }}>
          <button
            type="button"
            className={`segment ${language === "hindi" ? "segment-on" : ""}`}
            onClick={() => setLanguage("hindi")}
          >
            हिन्दी
          </button>
          <button
            type="button"
            className={`segment ${language === "english" ? "segment-on" : ""}`}
            onClick={() => setLanguage("english")}
          >
            English
          </button>
        </div>

        <div className="setting-col">
          <label htmlFor="rem-title">What should PFVB remind you about?</label>
          <div style={{ display: "flex", gap: "0.5rem" }}>
            <input
              id="rem-title"
              className="sos-input"
              style={{ flex: 1 }}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Take thyroid medicine"
              maxLength={80}
            />
            <button
              type="button"
              className={`btn-secondary ${listening ? "ctl-active" : ""}`}
              disabled={!supported}
              onClick={() => {
                unlockSpeech();
                listening ? stop() : start();
              }}
              aria-label="Speak the reminder text"
            >
              {listening ? "●" : <BwIcon name="mic" size={16} />}
            </button>
          </div>
          <label htmlFor="rem-due">When?</label>
          <input
            id="rem-due"
            className="sos-input"
            type="datetime-local"
            value={due}
            onChange={(e) => setDue(e.target.value)}
          />
          <button
            type="button"
            className="btn-primary"
            onClick={addReminder}
            disabled={!title.trim() || !due}
          >
            + Save reminder
          </button>
          {!supported && (
            <p className="setting-hint">
              Voice input needs Chrome or Edge — typing works everywhere.
            </p>
          )}
        </div>

        <div aria-live="assertive">
          {dueAlert && (
            <div className="alert-banner alert-critical">
              <span className="alert-level">Reminder</span>
              <p className="alert-text">{dueAlert.title}</p>
              <p className="vb-hint">was due {fmt(dueAlert.due)}</p>
            </div>
          )}
        </div>

        {pending.length > 0 && (
          <>
            <h3 className="guide-service-title">Upcoming</h3>
            <ul className="guide-steps" aria-label="Upcoming reminders">
              {pending.map((r) => (
                <li key={r.id} className="guide-step guide-step-current">
                  <span className="guide-step-number" aria-hidden="true"><BwIcon name="bell" size={16} /></span>
                  <div style={{ flex: 1 }}>
                    <h3>{r.title}</h3>
                    <p>{fmt(r.due)}</p>
                  </div>
                  <button
                    type="button"
                    className="sos-remove"
                    onClick={() => removeReminder(r.id)}
                    aria-label={`Delete reminder ${r.title}`}
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}

        {past.length > 0 && (
          <>
            <h3 className="guide-service-title">Already reminded</h3>
            <ul className="guide-steps" aria-label="Past reminders">
              {past.map((r) => (
                <li key={r.id} className="guide-step guide-step-done">
                  <span className="guide-step-number" aria-hidden="true"><BwIcon name="check" size={16} /></span>
                  <div style={{ flex: 1 }}>
                    <h3>{r.title}</h3>
                    <p>{fmt(r.due)}</p>
                  </div>
                  <button
                    type="button"
                    className="sos-remove"
                    onClick={() => removeReminder(r.id)}
                    aria-label={`Delete reminder ${r.title}`}
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </main>
  );
}
