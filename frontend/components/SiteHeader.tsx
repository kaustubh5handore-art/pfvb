"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { BwIcon } from "@/components/icons/BwIcon";
import { AgentExpression } from "@/components/agent/AgentExpression";

/**
 * Sticky frosted site header — the PFVB brand mark plus a small, quiet nav.
 * Desktop: logo + links + primary pill CTA. Mobile: logo + CTA + a real
 * Menu button (the old layout simply hid all navigation on small screens,
 * which made every feature unreachable).
 *
 * Keyboard behavior: Escape closes the menu, focus moves to the first item
 * on open and returns to the Menu button on close, and Tab wraps inside
 * the open menu so keyboard users never fall behind the dropdown.
 */
const NAV_LINKS = [
  { href: "/access", label: "Access Mode" },
  { href: "/assist", label: "Assistive tools" },
  { href: "/guide", label: "Guide" },
  { href: "/impact", label: "Impact" },
];

const MENU_LINKS = [
  { href: "/dora", label: "Talk to Dora" },
  ...NAV_LINKS,
  { href: "/ask", label: "Ask a question" },
  { href: "/document", label: "Read a document" },
  { href: "/grievance", label: "File a complaint" },
  { href: "/settings", label: "Accessibility Center" },
];

export default function SiteHeader() {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuListRef = useRef<HTMLUListElement>(null);

  // Move focus into the menu when it opens; restore it to the button when
  // it closes (whether via Escape, the button, or a navigation).
  useEffect(() => {
    if (menuOpen) {
      menuListRef.current?.querySelector<HTMLAnchorElement>("a")?.focus();
    }
  }, [menuOpen]);

  const closeMenu = (restoreFocus: boolean) => {
    setMenuOpen(false);
    if (restoreFocus) menuButtonRef.current?.focus();
  };

  const onMenuKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    if (event.key === "Tab" && menuListRef.current) {
      const focusables = menuListRef.current.querySelectorAll<HTMLElement>("a, button");
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };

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
          <Link href="/settings" className="nav-link" aria-label="Accessibility Center">
            Accessibility
          </Link>
          <Link href="/dora" className="dora-launcher" aria-label="Talk to Dora, the PFVB assistant" data-pfvb-control="ask">
            <AgentExpression state="idle" size={20} variant="compact" animated={false} style={{ marginRight: 6 }} /> Dora
          </Link>
          <Link href="/navigate" className="btn-primary">
            Start Navigating
          </Link>
        </nav>

        <button
          type="button"
          ref={menuButtonRef}
          className="menu-button"
          aria-expanded={menuOpen}
          aria-controls="site-menu"
          onClick={() => (menuOpen ? closeMenu(false) : setMenuOpen(true))}
        >
          {menuOpen ? "Close" : "Menu"}
        </button>
      </div>

      {menuOpen && (
        <nav
          id="site-menu"
          aria-label="Main navigation, mobile"
          className="site-menu"
          onKeyDown={onMenuKeyDown}
        >
          <ul className="site-menu-list" ref={menuListRef}>
            {MENU_LINKS.map((link) => (
              <li key={link.href}>
                <Link
                  href={link.href}
                  className="nav-link"
                  onClick={() => closeMenu(false)}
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
                onClick={() => closeMenu(false)}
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
