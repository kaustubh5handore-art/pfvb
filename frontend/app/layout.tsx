import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import { GeistMono } from "geist/font/mono";
import FoundBanner from "@/components/FoundBanner";
import "./globals.css";

// Mintlify-style pairing, self-hosted at build time (no runtime CDN):
// Inter carries all UI prose and headings; Geist Mono is reserved for
// HUD/meta readouts.
const inter = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-ui",
  display: "swap",
});

export const metadata: Metadata = {
  title: "PFVB — AI navigation and government-services help for India",
  description:
    "PathFinder + VoiceBridge: real-time AI navigation for visually impaired Indians, plus spoken help with government processes, documents, and complaints - in Hindi, Marathi, Tamil, or English.",
  manifest: "/manifest.json",
  icons: {
    icon: [{ url: "/icons/favicon-32.png", type: "image/png" }],
    apple: [{ url: "/icons/icon-192.png" }],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#ffffff",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${GeistMono.variable}`}>
      <head>
        {/* Apply persisted accessibility settings before first paint. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var s=JSON.parse(localStorage.getItem('pathfinder_settings')||'{}');if(s.highContrast)document.documentElement.setAttribute('data-contrast','high');if(s.textSize)document.documentElement.setAttribute('data-textsize',s.textSize);}catch(e){}`,
          }}
        />
      </head>
      <body>
        <FoundBanner />
        {children}
        {/* Register the offline service worker (production builds only). */}
        <script
          dangerouslySetInnerHTML={{
            __html: `if ('serviceWorker' in navigator && location.protocol === 'https:') {
              window.addEventListener('load', function () {
                navigator.serviceWorker.register('/sw.js').catch(function () {});
              });
            }`,
          }}
        />
      </body>
    </html>
  );
}
