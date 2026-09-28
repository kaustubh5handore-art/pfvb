"use client";

import Link from "next/link";
import { useState } from "react";

/**
 * Sticky frosted site header — the PFVB brand mark plus a small, quiet nav.
 * Desktop: logo + links + primary pill CTA. Mobile: logo + CTA + a real
 * Menu button (the old layout simply hid all navigation on small screens,
 * which made every feature unreachable).
 */
const NAV_LINKS = [
  { href: "/access", label: "Access Mode" },
  { href: "/assist", label: "Assistive tools" },
  { href: "/guide", label: "Guide" },
  { href: "/impact", label: "Impact" },
];

const MENU_LINKS = [
  ...NAV_LINKS,
  { href: "/ask", label: "Ask a question" },
  { href: "/document", label: "Read a document" },
  { href: "/grievance", label: "File a complaint" },
];

export default function SiteHeader() {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <header className="site-header">
      <div className="site-header-row">
        <Link
          href="/"
          aria-label="PFVB home"
          style={{ display: "inline-flex", borderRadius: 9 }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="" className="header-logo" />
        </Link>

        <nav className="site-nav" aria-label="Main navigation">
          {NAV_LINKS.map((link) => (
            <Link key={link.href} href={link.href} className="nav-link">
              {link.label}
            </Link>
          ))}
          <Link href="/navigate" className="btn-primary">
            Start Navigating
          </Link>
        </nav>

        <button
          type="button"
          className="menu-button"
          aria-expanded={menuOpen}
          aria-controls="site-menu"
          onClick={() => setMenuOpen((open) => !open)}
        >
          {menuOpen ? "Close" : "Menu"}
        </button>
      </div>

      {menuOpen && (
        <nav id="site-menu" aria-label="Main navigation, mobile" className="site-menu">
          <ul className="site-menu-list">
            {MENU_LINKS.map((link) => (
              <li key={link.href}>
                <Link
                  href={link.href}
                  className="nav-link"
                  onClick={() => setMenuOpen(false)}
                >
                  {link.label}
                </Link>
              </li>
            ))}
            <li>
              <Link
                href="/navigate"
                className="btn-primary"
                style={{ marginTop: "0.75rem", width: "100%" }}
                onClick={() => setMenuOpen(false)}
              >
                Start Navigating
              </Link>
            </li>
          </ul>
        </nav>
      )}
    </header>
  );
}
