import React from "react";

export type BwIconName =
  | "handshake"
  | "building"
  | "sos"
  | "warning"
  | "gavel"
  | "compass"
  | "settings"
  | "brain"
  | "hand"
  | "ear"
  | "eye"
  | "mic"
  | "voice"
  | "volume"
  | "document"
  | "align"
  | "banknote"
  | "camera"
  | "image"
  | "lock"
  | "unlock"
  | "check"
  | "repeat"
  | "stop"
  | "phone"
  | "message"
  | "bell"
  | "vibrate"
  | "lightning"
  | "shield"
  | "sparkles"
  | "keyboard"
  | "sliders"
  | "walk"
  | "car"
  | "bus"
  | "train"
  | "taxi"
  | "metro"
  | "map"
  | "cloud"
  | "thermometer"
  | "lightbulb"
  | "search"
  | "briefcase"
  | "graduation"
  | "laptop"
  | "pin"
  | "hazard"
  | "close";

export interface BwIconProps extends React.SVGProps<SVGSVGElement> {
  name: BwIconName;
  size?: number | string;
  className?: string;
  style?: React.CSSProperties;
  strokeWidth?: number;
}

/**
 * BwIcon — High-contrast black & white monochrome icon set for PFVB.
 * Clean, bold, recognizable silhouettes and vector line art.
 */
export function BwIcon({
  name,
  size = 20,
  className = "",
  style,
  strokeWidth = 2.2,
  ...rest
}: BwIconProps) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    className: `bw-icon ${className}`.trim(),
    style: { display: "inline-block", verticalAlign: "middle", flexShrink: 0, ...style },
    "aria-hidden": true,
    ...rest,
  };

  switch (name) {
    case "handshake":
      return (
        <svg {...common}>
          <path d="M11 17l2 2a1 1 0 0 0 1.4 0l3.6-3.6a2 2 0 0 0 0-2.8l-1.5-1.5" />
          <path d="M13 7l-2-2a1 1 0 0 0-1.4 0L6 8.6a2 2 0 0 0 0 2.8l1.5 1.5" />
          <path d="M2 14l6-6M22 10l-6 6M7 13l3 3M17 11l-3-3" />
        </svg>
      );

    case "building":
      return (
        <svg {...common}>
          <path d="M3 21h18M5 21V10M9 21V10M15 21V10M19 21V10M2 10l10-7 10 7M4 10h16" />
        </svg>
      );

    case "sos":
      return (
        <svg {...common}>
          <rect x="2" y="4" width="20" height="16" rx="4" />
          <path d="M6 9.5c0-.8.7-1.5 1.5-1.5h1c.8 0 1.5.7 1.5 1.5 0 1.5-4 1.5-4 3 0 .8.7 1.5 1.5 1.5h1c.8 0 1.5-.7 1.5-1.5" />
          <circle cx="12" cy="12" r="2.5" />
          <path d="M16 9.5c0-.8.7-1.5 1.5-1.5h1c.8 0 1.5.7 1.5 1.5 0 1.5-4 1.5-4 3 0 .8.7 1.5 1.5 1.5h1c.8 0 1.5-.7 1.5-1.5" />
        </svg>
      );

    case "warning":
    case "hazard":
      return (
        <svg {...common}>
          <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
          <line x1="12" y1="9" x2="12" y2="13" />
          <circle cx="12" cy="17" r="1" fill="currentColor" />
        </svg>
      );

    case "gavel":
      return (
        <svg {...common}>
          <path d="M14 13l-7.5 7.5a2.12 2.12 0 1 1-3-3L11 10" />
          <path d="M16 8l2-2a2 2 0 0 1 2.83 0l1.17 1.17a2 2 0 0 1 0 2.83l-2 2" />
          <path d="M11 3l4 4-7 7-4-4z" />
        </svg>
      );

    case "compass":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="10" />
          <polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76" fill="currentColor" fillOpacity="0.25" />
          <path d="M16.24 7.76L14.12 14.12 7.76 16.24 9.88 9.88z" />
        </svg>
      );

    case "settings":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
      );

    case "brain":
      return (
        <svg {...common}>
          <path d="M9.5 2A4.5 4.5 0 0 0 5 6.5c0 .4.05.8.15 1.18A4.5 4.5 0 0 0 3 11.5c0 1.8 1.05 3.36 2.58 4.08A4.5 4.5 0 0 0 9.5 21c.88 0 1.7-.25 2.5-.7.8.45 1.62.7 2.5.7a4.5 4.5 0 0 0 3.92-5.42A4.5 4.5 0 0 0 21 11.5a4.5 4.5 0 0 0-2.15-3.82c.1-.38.15-.78.15-1.18A4.5 4.5 0 0 0 14.5 2c-1.02 0-1.96.34-2.5.92A3.5 3.5 0 0 0 9.5 2Z" />
          <line x1="12" y1="3" x2="12" y2="21" />
          <path d="M8 8a2.5 2.5 0 0 1 2.5 2.5M16 8a2.5 2.5 0 0 0-2.5 2.5M8 15a2.5 2.5 0 0 0 2.5-2.5M16 15a2.5 2.5 0 0 1-2.5-2.5" />
        </svg>
      );

    case "hand":
      return (
        <svg {...common}>
          <path d="M18 11V6a2 2 0 0 0-4 0v4M14 6V4a2 2 0 0 0-4 0v6M10 5V3a2 2 0 0 0-4 0v9M6 8a2 2 0 0 0-4 0v4a10 10 0 0 0 10 10h2a8 8 0 0 0 8-8v-3a2 2 0 0 0-4 0" />
        </svg>
      );

    case "ear":
      return (
        <svg {...common}>
          <path d="M6 8.5a6 6 0 0 1 12 0c0 4-2.5 6-3.5 8.5-.7 1.8-2 2.5-3.5 2.5a3 3 0 0 1-3-3c0-1.5 1-2.5 1.5-3.5.5-1 1-1.8 1-2.5a2 2 0 1 0-4 0" />
          <path d="M18 4a9 9 0 0 1 3 4M19 1a12 12 0 0 1 4 7" />
        </svg>
      );

    case "eye":
      return (
        <svg {...common}>
          <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z" />
          <circle cx="12" cy="12" r="3" fill="currentColor" />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
        </svg>
      );

    case "mic":
      return (
        <svg {...common}>
          <rect x="9" y="2" width="6" height="12" rx="3" fill="currentColor" fillOpacity="0.2" />
          <path d="M5 10a7 7 0 0 0 14 0M12 17v4M8 21h8" />
        </svg>
      );

    case "voice":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="4" fill="currentColor" fillOpacity="0.2" />
          <path d="M2 20v-2a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v2" />
          <path d="M16 6a5 5 0 0 1 0 7M19 3a9 9 0 0 1 0 13" />
        </svg>
      );

    case "volume":
      return (
        <svg {...common}>
          <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" fillOpacity="0.2" />
          <path d="M15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14" />
        </svg>
      );

    case "document":
      return (
        <svg {...common}>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
          <line x1="16" y1="13" x2="8" y2="13" />
          <line x1="16" y1="17" x2="8" y2="17" />
          <line x1="10" y1="9" x2="8" y2="9" />
        </svg>
      );

    case "align":
      return (
        <svg {...common}>
          <line x1="21" y1="6" x2="3" y2="6" />
          <line x1="15" y1="12" x2="3" y2="12" />
          <line x1="19" y1="18" x2="3" y2="18" />
        </svg>
      );

    case "banknote":
      return (
        <svg {...common}>
          <rect x="2" y="6" width="20" height="12" rx="2" />
          <circle cx="12" cy="12" r="3" fill="currentColor" fillOpacity="0.2" />
          <line x1="6" y1="12" x2="6.01" y2="12" strokeWidth={3} />
          <line x1="18" y1="12" x2="18.01" y2="12" strokeWidth={3} />
        </svg>
      );

    case "camera":
      return (
        <svg {...common}>
          <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
          <circle cx="12" cy="13" r="4" fill="currentColor" fillOpacity="0.2" />
        </svg>
      );

    case "image":
      return (
        <svg {...common}>
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <circle cx="8.5" cy="8.5" r="1.5" fill="currentColor" />
          <polyline points="21 15 16 10 5 21" />
        </svg>
      );

    case "lock":
      return (
        <svg {...common}>
          <rect x="3" y="11" width="18" height="11" rx="2" />
          <path d="M7 11V7a5 5 0 0 1 10 0v4" />
        </svg>
      );

    case "unlock":
      return (
        <svg {...common}>
          <rect x="3" y="11" width="18" height="11" rx="2" />
          <path d="M7 11V7a5 5 0 0 1 9.9-1" />
        </svg>
      );

    case "check":
      return (
        <svg {...common}>
          <polyline points="20 6 9 17 4 12" />
        </svg>
      );

    case "repeat":
      return (
        <svg {...common}>
          <polyline points="17 1 21 5 17 9" />
          <path d="M3 11V9a4 4 0 0 1 4-4h14" />
          <polyline points="7 23 3 19 7 15" />
          <path d="M21 13v2a4 4 0 0 1-4 4H3" />
        </svg>
      );

    case "stop":
      return (
        <svg {...common}>
          <rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" />
        </svg>
      );

    case "phone":
      return (
        <svg {...common}>
          <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
        </svg>
      );

    case "message":
      return (
        <svg {...common}>
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
      );

    case "bell":
      return (
        <svg {...common}>
          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
      );

    case "vibrate":
      return (
        <svg {...common}>
          <rect x="7" y="2" width="10" height="20" rx="2" />
          <line x1="12" y1="18" x2="12.01" y2="18" strokeWidth={3} />
          <path d="M2 8a7 7 0 0 1 0 8M22 8a7 7 0 0 0 0 8M4 10a4 4 0 0 1 0 4M20 10a4 4 0 0 0 0 4" />
        </svg>
      );

    case "lightning":
      return (
        <svg {...common}>
          <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" fill="currentColor" fillOpacity="0.25" />
          <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
        </svg>
      );

    case "shield":
      return (
        <svg {...common}>
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
        </svg>
      );

    case "sparkles":
      return (
        <svg {...common}>
          <path d="m12 3-1.9 4.1L6 9l4.1 1.9L12 15l1.9-4.1L18 9l-4.1-1.9z" fill="currentColor" fillOpacity="0.2" />
          <path d="m12 3-1.9 4.1L6 9l4.1 1.9L12 15l1.9-4.1L18 9l-4.1-1.9z" />
          <path d="M19 16l-.9 1.9L16 19l2.1.9.9 2.1.9-2.1L22 19l-2.1-1.1z" />
        </svg>
      );

    case "keyboard":
      return (
        <svg {...common}>
          <rect x="2" y="4" width="20" height="16" rx="2" />
          <line x1="6" y1="8" x2="6.01" y2="8" strokeWidth={3} />
          <line x1="10" y1="8" x2="10.01" y2="8" strokeWidth={3} />
          <line x1="14" y1="8" x2="14.01" y2="8" strokeWidth={3} />
          <line x1="18" y1="8" x2="18.01" y2="8" strokeWidth={3} />
          <line x1="6" y1="12" x2="6.01" y2="12" strokeWidth={3} />
          <line x1="10" y1="12" x2="10.01" y2="12" strokeWidth={3} />
          <line x1="14" y1="12" x2="14.01" y2="12" strokeWidth={3} />
          <line x1="18" y1="12" x2="18.01" y2="12" strokeWidth={3} />
          <line x1="7" y1="16" x2="17" y2="16" />
        </svg>
      );

    case "sliders":
      return (
        <svg {...common}>
          <line x1="4" y1="21" x2="4" y2="14" />
          <line x1="4" y1="10" x2="4" y2="3" />
          <line x1="12" y1="21" x2="12" y2="12" />
          <line x1="12" y1="8" x2="12" y2="3" />
          <line x1="20" y1="21" x2="20" y2="16" />
          <line x1="20" y1="12" x2="20" y2="3" />
          <line x1="1" y1="14" x2="7" y2="14" />
          <line x1="9" y1="8" x2="15" y2="8" />
          <line x1="17" y1="16" x2="23" y2="16" />
        </svg>
      );

    case "walk":
      return (
        <svg {...common}>
          <circle cx="13.5" cy="4.5" r="2.5" fill="currentColor" />
          <path d="M13 8l-3 4 3 3v6M10 12l-3-2M15 15l3 2" />
        </svg>
      );

    case "car":
      return (
        <svg {...common}>
          <path d="M5 17h14M5 17a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.5L8 4h8l1.5 3H19a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2M5 17v2M19 17v2" />
          <circle cx="7.5" cy="13.5" r="1.5" fill="currentColor" />
          <circle cx="16.5" cy="13.5" r="1.5" fill="currentColor" />
        </svg>
      );

    case "bus":
      return (
        <svg {...common}>
          <rect x="4" y="3" width="16" height="15" rx="3" />
          <line x1="4" y1="10" x2="20" y2="10" />
          <line x1="8" y1="18" x2="8" y2="21" />
          <line x1="16" y1="18" x2="16" y2="21" />
          <circle cx="7.5" cy="14.5" r="1.5" fill="currentColor" />
          <circle cx="16.5" cy="14.5" r="1.5" fill="currentColor" />
        </svg>
      );

    case "train":
    case "metro":
      return (
        <svg {...common}>
          <rect x="4" y="3" width="16" height="15" rx="3" />
          <line x1="4" y1="10" x2="20" y2="10" />
          <line x1="12" y1="3" x2="12" y2="10" />
          <line x1="8" y1="18" x2="5" y2="21" />
          <line x1="16" y1="18" x2="19" y2="21" />
          <circle cx="8" cy="14" r="1" fill="currentColor" />
          <circle cx="16" cy="14" r="1" fill="currentColor" />
        </svg>
      );

    case "taxi":
      return (
        <svg {...common}>
          <path d="M5 17h14M5 17a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.5L8 4h8l1.5 3H19a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2M5 17v2M19 17v2" />
          <rect x="10" y="2" width="4" height="2" fill="currentColor" />
          <circle cx="7.5" cy="13.5" r="1.5" fill="currentColor" />
          <circle cx="16.5" cy="13.5" r="1.5" fill="currentColor" />
        </svg>
      );

    case "map":
      return (
        <svg {...common}>
          <polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6" />
          <line x1="8" y1="2" x2="8" y2="18" />
          <line x1="16" y1="6" x2="16" y2="22" />
        </svg>
      );

    case "cloud":
      return (
        <svg {...common}>
          <path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z" />
        </svg>
      );

    case "thermometer":
      return (
        <svg {...common}>
          <path d="M14 14.76V3.5a2.5 2.5 0 0 0-5 0v11.26a4.5 4.5 0 1 0 5 0z" />
          <circle cx="11.5" cy="17.5" r="1.5" fill="currentColor" />
        </svg>
      );

    case "lightbulb":
      return (
        <svg {...common}>
          <path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7v2.3h8v-2.3A7 7 0 0 0 12 2z" />
        </svg>
      );

    case "search":
      return (
        <svg {...common}>
          <circle cx="11" cy="11" r="8" />
          <line x1="21" y1="21" x2="16.65" y2="16.65" />
        </svg>
      );

    case "briefcase":
      return (
        <svg {...common}>
          <rect x="2" y="7" width="20" height="14" rx="2" />
          <path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2" />
          <line x1="12" y1="11" x2="12" y2="13" />
        </svg>
      );

    case "graduation":
      return (
        <svg {...common}>
          <path d="M22 10v6M2 10l10-5 10 5-10 5z" />
          <path d="M6 12v5c0 2 3 3 6 3s6-1 6-3v-5" />
        </svg>
      );

    case "laptop":
      return (
        <svg {...common}>
          <rect x="4" y="4" width="16" height="11" rx="2" />
          <line x1="2" y1="20" x2="22" y2="20" />
        </svg>
      );

    case "pin":
      return (
        <svg {...common}>
          <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
          <circle cx="12" cy="10" r="3" fill="currentColor" />
        </svg>
      );

    case "close":
      return (
        <svg {...common}>
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      );

    default:
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
        </svg>
      );
  }
}

export default BwIcon;
