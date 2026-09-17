"use client";

export type Language = "hindi" | "marathi" | "tamil" | "english";

interface LanguagePickerProps {
  value: Language;
  onChange: (language: Language) => void;
  disabled?: boolean;
}

const LANGUAGES: { value: Language; label: string; native: string }[] = [
  { value: "hindi", label: "Hindi", native: "हिन्दी" },
  { value: "marathi", label: "Marathi", native: "मराठी" },
  { value: "tamil", label: "Tamil", native: "தமிழ்" },
  { value: "english", label: "English", native: "English" },
];

/**
 * Large-touch-target language selector, keyboard navigable and ARIA-labelled.
 */
export default function LanguagePicker({ value, onChange, disabled }: LanguagePickerProps) {
  return (
    <div
      className="language-picker"
      role="radiogroup"
      aria-label="Select voice language"
    >
      {LANGUAGES.map((lang) => (
        <button
          key={lang.value}
          type="button"
          role="radio"
          aria-checked={value === lang.value}
          disabled={disabled}
          onClick={() => onChange(lang.value)}
          className={`language-option ${value === lang.value ? "language-selected" : ""}`}
        >
          <span className="language-native">{lang.native}</span>
          <span className="language-label">{lang.label}</span>
        </button>
      ))}
    </div>
  );
}
