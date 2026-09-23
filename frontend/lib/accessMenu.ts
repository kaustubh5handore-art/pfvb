/**
 * accessMenu.ts — the single source of truth for PFVB's Access Mode menu.
 * Voice keywords (English + Hindi), route, vibration count index, and the
 * spoken label all live together so the voice menu, the visual menu, and
 * the vibration language can never drift apart.
 */

export interface AccessMenuItem {
  route: string;
  label: string;
  spoken: string;
  keywords: string[];
}

/** Order defines the vibration count (item 1 = 1 pulse, item 6 = 6 pulses…). */
export const ACCESS_MENU: AccessMenuItem[] = [
  {
    route: "/navigate",
    label: "Walk safely",
    spoken: "Navigate — the camera watches your path and warns you",
    keywords: ["navigate", "walk", "walking", "path", "रास्ता", "चलना", "नेविगेट"],
  },
  {
    route: "/ask",
    label: "Ask a question",
    spoken: "Ask — speak any question about government services",
    keywords: ["ask", "question", "सवाल", "पूछ", "जानकारी"],
  },
  {
    route: "/guide",
    label: "Government service guide",
    spoken: "Guide — step by step help for Aadhaar, ration card, pension",
    keywords: ["guide", "government", "sarkari", "aadhaar", "आधार", "राशन", "गाइड"],
  },
  {
    route: "/captions",
    label: "Live captions",
    spoken: "Captions — read conversations live on screen",
    keywords: ["caption", "captions", "कैप्शन", "टेक्स्ट"],
  },
  {
    route: "/sound",
    label: "Sound alerts",
    spoken: "Sound alerts — feel and see loud sounds around you",
    keywords: ["sound", "alert", "आवाज़", "ध्वनि", "शोर"],
  },
  {
    route: "/money",
    label: "Currency reader",
    spoken: "Money — photograph a note and hear its value",
    keywords: ["money", "currency", "note", "पैसा", "नोट", "रुपया"],
  },
  {
    route: "/document",
    label: "Read a document",
    spoken: "Document — photograph any paper and hear it read",
    keywords: ["document", "read", "paper", "पढ़", "कागज", "दस्तावेज़"],
  },
  {
    route: "/transport",
    label: "Transport",
    spoken: "Transport — trains, buses, and cabs with disability booking help",
    keywords: ["transport", "bus", "train", "taxi", "cab", "बस", "ट्रेन", "कैब", "गाड़ी"],
  },
  {
    route: "/reminders",
    label: "Reminders",
    spoken: "Reminders — medicines and appointments by voice",
    keywords: ["reminder", "medicine", "दवा", "याद", "टिप्पणी"],
  },
  {
    route: "/sos",
    label: "Emergency SOS",
    spoken: "Emergency — call your contacts with one tap",
    keywords: ["sos", "emergency", "help", "मदद", "आपात"],
  },
];

export const ACCESS_CONTROL_WORDS = {
  repeat: ["repeat", "again", "menu", "फिर", "दोबारा", "मेनू"],
  stop: ["stop", "exit", "quit", "बंद", "बंद करो", "रुको"],
};
