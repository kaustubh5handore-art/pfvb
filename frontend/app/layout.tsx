import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import { GeistMono } from "geist/font/mono";
import ControlProvider from "@/components/ControlProvider";
import FoundBanner from "@/components/FoundBanner";
import OfflineBanner from "@/components/OfflineBanner";
import ReadAloudWidget from "@/components/ReadAloudWidget";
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
        {/* Apply persisted accessibility settings before first paint. The
            boolean list mirrors lib/settings.ts BOOL_ATTRS. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var s=JSON.parse(localStorage.getItem('pathfinder_settings')||'{}');var r=document.documentElement;var m={highContrast:'data-contrast',dyslexiaFont:'data-dyslexia',letterSpacing:'data-letterspacing',lineSpacing:'data-linespacing',grayscale:'data-grayscale',bigTargets:'data-bigtargets',reduceMotion:'data-reducemotion',sensoryMode:'data-sensory',focusMode:'data-focusmode',simpleMode:'data-simple'};for(var k in m){if(s[k])r.setAttribute(m[k],'1');else r.removeAttribute(m[k]);}if(s.textSize)r.setAttribute('data-textsize',s.textSize);}catch(e){}`,
          }}
        />
      </head>
      <body>
        <ControlProvider />
        <a href="#main-content" className="skip-link">
          Skip to main content
        </a>
        <FoundBanner />
        <OfflineBanner />
        {/* Skip-link target: focusable so keyboard/screen-reader users land
            at the start of the page content, past the header. */}
        <div id="main-content" tabIndex={-1}>
          {children}
        </div>
        <ReadAloudWidget />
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
