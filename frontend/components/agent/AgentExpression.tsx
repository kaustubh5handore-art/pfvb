"use client";

import React, { useId } from "react";

export type AgentExpressionState =
  | "idle"
  | "listening"
  | "thinking"
  | "processing"
  | "speaking"
  | "explaining"
  | "helping"
  | "success"
  | "warning"
  | "error"
  | "offline"
  | "privacy";

export interface AgentExpressionProps {
  /** The current visual expression state of the AI agent */
  state?: AgentExpressionState;
  /** Size in pixels (width and height) */
  size?: number | string;
  /** Additional CSS class names */
  className?: string;
  /** Custom inline style */
  style?: React.CSSProperties;
  /** Accessible label overriding the default state description */
  label?: string;
  /** Whether to render a readable text status badge alongside the avatar */
  showLabel?: boolean;
  /** Display variant: avatar (standard), compact (small inline), badge (with pill), hero (large) */
  variant?: "avatar" | "compact" | "badge" | "hero";
  /** Name of the AI companion (defaults to "Dora") */
  agentName?: string;
  /** Whether subtle motion animations are enabled (defaults to true; respects prefers-reduced-motion) */
  animated?: boolean;
}

/** Human-readable status labels for each state */
export const STATE_LABELS: Record<AgentExpressionState, string> = {
  idle: "Ready",
  listening: "Listening",
  thinking: "Thinking",
  processing: "Working",
  speaking: "Speaking",
  explaining: "Explaining",
  helping: "Here to help",
  success: "Done",
  warning: "Notice",
  error: "Needs attention",
  offline: "Offline",
  privacy: "Privacy protected",
};

/** Screen reader descriptions */
export const STATE_DESCRIPTIONS: Record<AgentExpressionState, string> = {
  idle: "calm, neutral and ready to assist",
  listening: "actively listening to your voice input",
  thinking: "thoughtfully analyzing information",
  processing: "working on your request",
  speaking: "speaking response aloud",
  explaining: "sharing guidance and answers clearly",
  helping: "supportive and ready to guide you",
  success: "task completed successfully",
  warning: "alerting you to an important detail",
  error: "encountered an issue that needs your review",
  offline: "disconnected from network services",
  privacy: "camera and voice inputs are securely closed",
};

export function AgentExpression({
  state = "idle",
  size,
  className = "",
  style,
  label,
  showLabel = false,
  variant = "avatar",
  agentName = "Dora",
  animated = true,
}: AgentExpressionProps) {
  const uid = useId().replace(/:/g, "_");

  // Determine dimension
  const defaultSize = variant === "compact" ? 28 : variant === "hero" ? 80 : 44;
  const dimension = size ?? defaultSize;
  const statusText = label ?? STATE_LABELS[state];
  const ariaDescription = `${agentName} is ${STATE_DESCRIPTIONS[state]}`;

  return (
    <div
      className={`pfvb-agent-expression pfvb-agent-${variant} ${className}`}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: variant === "compact" ? "6px" : "10px",
        verticalAlign: "middle",
        ...style,
      }}
      role="img"
      aria-label={ariaDescription}
    >
      <svg
        viewBox="0 0 64 64"
        width={dimension}
        height={dimension}
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        style={{
          display: "block",
          flexShrink: 0,
          color: "currentColor",
        }}
        aria-hidden="true"
      >
        <defs>
          <style>{`
            @keyframes pfvb-idle-float {
              0% { transform: translateY(0px); }
              50% { transform: translateY(-1.5px); }
              100% { transform: translateY(0px); }
            }
            @keyframes pfvb-listen-pulse {
              0% { opacity: 0.3; transform: scale(0.92); }
              50% { opacity: 1; transform: scale(1.06); }
              100% { opacity: 0.3; transform: scale(0.92); }
            }
            @keyframes pfvb-think-dot {
              0% { opacity: 0.2; transform: translateY(0); }
              50% { opacity: 1; transform: translateY(-1.5px); }
              100% { opacity: 0.2; transform: translateY(0); }
            }
            @keyframes pfvb-proc-spin {
              0% { transform: rotate(0deg); }
              100% { transform: rotate(360deg); }
            }
            @keyframes pfvb-speak-pulse {
              0% { transform: scaleY(0.65); opacity: 0.5; }
              50% { transform: scaleY(1.35); opacity: 1; }
              100% { transform: scaleY(0.65); opacity: 0.5; }
            }
            @keyframes pfvb-success-nod {
              0% { transform: translateY(0) scale(1); }
              40% { transform: translateY(-2px) scale(1.02); }
              100% { transform: translateY(0) scale(1); }
            }
            @keyframes pfvb-warn-blink {
              0%, 100% { opacity: 1; }
              50% { opacity: 0.4; }
            }
            .pfvb-anim-${uid}-idle {
              ${animated ? "animation: pfvb-idle-float 3.5s ease-in-out infinite;" : ""}
              transform-origin: 32px 32px;
            }
            .pfvb-anim-${uid}-listening {
              ${animated ? "animation: pfvb-listen-pulse 1.8s ease-in-out infinite;" : ""}
              transform-origin: 52px 32px;
            }
            .pfvb-anim-${uid}-think-1 {
              ${animated ? "animation: pfvb-think-dot 1.6s ease-in-out infinite; animation-delay: 0s;" : ""}
            }
            .pfvb-anim-${uid}-think-2 {
              ${animated ? "animation: pfvb-think-dot 1.6s ease-in-out infinite; animation-delay: 0.3s;" : ""}
            }
            .pfvb-anim-${uid}-think-3 {
              ${animated ? "animation: pfvb-think-dot 1.6s ease-in-out infinite; animation-delay: 0.6s;" : ""}
            }
            .pfvb-anim-${uid}-spin {
              ${animated ? "animation: pfvb-proc-spin 3s linear infinite;" : ""}
              transform-origin: 32px 14px;
            }
            .pfvb-anim-${uid}-speak {
              ${animated ? "animation: pfvb-speak-pulse 0.75s ease-in-out infinite;" : ""}
              transform-origin: 48px 38px;
            }
            .pfvb-anim-${uid}-success {
              ${animated ? "animation: pfvb-success-nod 2.5s ease-in-out infinite;" : ""}
              transform-origin: 32px 32px;
            }
            .pfvb-anim-${uid}-warn {
              ${animated ? "animation: pfvb-warn-blink 2s ease-in-out infinite;" : ""}
            }
            @media (prefers-reduced-motion: reduce) {
              .pfvb-anim-${uid}-idle,
              .pfvb-anim-${uid}-listening,
              .pfvb-anim-${uid}-think-1,
              .pfvb-anim-${uid}-think-2,
              .pfvb-anim-${uid}-think-3,
              .pfvb-anim-${uid}-spin,
              .pfvb-anim-${uid}-speak,
              .pfvb-anim-${uid}-success,
              .pfvb-anim-${uid}-warn {
                animation: none !important;
              }
            }
          `}</style>
        </defs>

        {/* Outer Circular Shield / Border */}
        <circle
          cx="32"
          cy="32"
          r="29"
          stroke="currentColor"
          strokeWidth="2.4"
          fill="var(--bg-primary, #ffffff)"
        />

        {/* Root Character Group with Idle Float */}
        <g className={`pfvb-anim-${uid}-idle`}>
          {/* Head & Hair Structure */}
          {/* Back Hair Contour */}
          <path
            d="M20 23C20 15 25 10 32 10C39 10 44 15 44 23C44 29 43 36 41 40C40 42 39 42 38 39C37 36 37 31 37 30C37 30 35 32 32 32C29 32 27 30 27 30C27 31 27 36 26 39C25 42 24 42 23 40C21 36 20 29 20 23Z"
            fill="currentColor"
          />

          {/* Face Area */}
          <path
            d="M24 24C24 19 27 16 32 16C37 16 40 19 40 24C40 31 38 37 32 37C26 37 24 31 24 24Z"
            fill="var(--bg-primary, #ffffff)"
            stroke="currentColor"
            strokeWidth="1.8"
          />

          {/* Front Bangs / Hair Trim */}
          <path
            d="M23 21C27 17 33 16 38 19C40 20 40 23 40 23C37 20 33 20 29 22C26 23 24 26 23 27C23 25 23 23 23 21Z"
            fill="currentColor"
          />

          {/* Headset Arc over Head */}
          <path
            d="M17 28C17 18 23 11 32 11C41 11 47 18 47 28"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          {/* Left Earpiece */}
          <rect
            x="14.5"
            y="26"
            width="4.5"
            height="9"
            rx="2.2"
            fill="currentColor"
          />
          {/* Right Earpiece */}
          <rect
            x="45"
            y="26"
            width="4.5"
            height="9"
            rx="2.2"
            fill="currentColor"
          />

          {/* Torso / Shoulders Collar Silhouette */}
          <path
            d="M19 55C20 47 25 43 32 43C39 43 44 47 45 55"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            fill="none"
          />

          {/* =================================================== */}
          {/* EXPRESSION SPECIFIC FEATURES (Eyes, Mouth, Accents) */}
          {/* =================================================== */}

          {/* --- IDLE --- */}
          {state === "idle" && (
            <g>
              {/* Calm, warm open eyes */}
              <circle cx="28.5" cy="26" r="1.8" fill="currentColor" />
              <circle cx="35.5" cy="26" r="1.8" fill="currentColor" />
              {/* Gentle smile */}
              <path
                d="M29 31C30.5 33 33.5 33 35 31"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </g>
          )}

          {/* --- LISTENING --- */}
          {state === "listening" && (
            <g>
              {/* Attentive wide eyes */}
              <circle cx="28.5" cy="25.5" r="2.2" fill="currentColor" />
              <circle cx="35.5" cy="25.5" r="2.2" fill="currentColor" />
              {/* Attentive soft smile */}
              <path
                d="M30 31.5C31 32.5 33 32.5 34 31.5"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              {/* Acoustic Soundwave Pulses from Right Earphone */}
              <g className={`pfvb-anim-${uid}-listening`}>
                <path
                  d="M52 25C54.5 28 54.5 33 52 36"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
                <path
                  d="M56 22C59.5 26.5 59.5 34.5 56 39"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              </g>
            </g>
          )}

          {/* --- THINKING --- */}
          {state === "thinking" && (
            <g>
              {/* Inquiring Eyebrows */}
              <path d="M26.5 22.5L30.5 23.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              <path d="M33.5 22L37.5 21" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              {/* Eyes Looking Up and Right */}
              <circle cx="29.5" cy="25" r="1.8" fill="currentColor" />
              <circle cx="36.5" cy="24.5" r="1.8" fill="currentColor" />
              {/* Pensive mouth */}
              <path
                d="M30 32C31.5 31.5 33.5 31.5 34.5 32"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              {/* Thought dots ascending right */}
              <circle cx="43" cy="14" r="1.4" fill="currentColor" className={`pfvb-anim-${uid}-think-1`} />
              <circle cx="47" cy="11" r="1.8" fill="currentColor" className={`pfvb-anim-${uid}-think-2`} />
              <circle cx="52" cy="7.5" r="2.2" fill="currentColor" className={`pfvb-anim-${uid}-think-3`} />
            </g>
          )}

          {/* --- PROCESSING --- */}
          {state === "processing" && (
            <g>
              {/* Focused eyes */}
              <circle cx="28.5" cy="26" r="1.8" fill="currentColor" />
              <circle cx="35.5" cy="26" r="1.8" fill="currentColor" />
              {/* Composed line mouth */}
              <line x1="29.5" y1="31.5" x2="34.5" y2="31.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              {/* Subtle orbital gear / processing ring above head */}
              <g className={`pfvb-anim-${uid}-spin`}>
                <circle cx="32" cy="14" r="5" stroke="currentColor" strokeWidth="1.8" strokeDasharray="4 3" />
                <circle cx="32" cy="9" r="1.2" fill="currentColor" />
              </g>
            </g>
          )}

          {/* --- SPEAKING --- */}
          {state === "speaking" && (
            <g>
              {/* Expressive warm eyes */}
              <circle cx="28.5" cy="25.5" r="1.8" fill="currentColor" />
              <circle cx="35.5" cy="25.5" r="1.8" fill="currentColor" />
              {/* Articulating mouth */}
              <ellipse
                cx="32"
                cy="32"
                rx="2.5"
                ry="2"
                fill="currentColor"
              />
              {/* Radiating voice waves from lips */}
              <g className={`pfvb-anim-${uid}-speak`}>
                <path
                  d="M37 30C39 31 39 33 37 34"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
                <path
                  d="M40.5 28.5C43 30.5 43 33.5 40.5 35.5"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
              </g>
            </g>
          )}

          {/* --- EXPLAINING --- */}
          {state === "explaining" && (
            <g>
              {/* Clear, communicative eyes with lifted brows */}
              <path d="M26.5 22.5C28 21.5 30 22 30 22" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              <path d="M34 22C34 22 36 21.5 37.5 22.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              <circle cx="28.5" cy="25.5" r="1.8" fill="currentColor" />
              <circle cx="35.5" cy="25.5" r="1.8" fill="currentColor" />
              {/* Expressive welcoming smile */}
              <path
                d="M29 31C30.5 33.5 33.5 33.5 35 31"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              {/* Explaining hand gesture silhouette at shoulder */}
              <path
                d="M44 47C46 45 49 44 51 46C52 47 52 49 50 51"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
              {/* Small guide light / spark */}
              <path d="M52 38L52 42M50 40L54 40" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </g>
          )}

          {/* --- HELPING --- */}
          {state === "helping" && (
            <g>
              {/* Warm, empathetic eyes */}
              <circle cx="28.5" cy="26" r="1.8" fill="currentColor" />
              <circle cx="35.5" cy="26" r="1.8" fill="currentColor" />
              {/* Broad encouraging smile */}
              <path
                d="M28.5 31C30.5 33.8 33.5 33.8 35.5 31"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              {/* Supporting open-hand motif at bottom */}
              <path
                d="M26 48C28 46 32 46 34 48C36 46 40 46 42 48"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </g>
          )}

          {/* --- SUCCESS --- */}
          {state === "success" && (
            <g className={`pfvb-anim-${uid}-success`}>
              {/* Happy closed joyful eyes (^ ^) */}
              <path
                d="M26.5 26.5C27.5 24.5 29.5 24.5 30.5 26.5"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
              <path
                d="M33.5 26.5C34.5 24.5 36.5 24.5 37.5 26.5"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
              {/* Big happy smile */}
              <path
                d="M28.5 30C30 33.5 34 33.5 35.5 30"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
              {/* Checkmark Badge */}
              <circle cx="49" cy="47" r="8" fill="currentColor" />
              <path
                d="M45.5 47L48 49.5L52.5 44.5"
                stroke="var(--bg-primary, #ffffff)"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
          )}

          {/* --- WARNING --- */}
          {state === "warning" && (
            <g className={`pfvb-anim-${uid}-warn`}>
              {/* Focused straight brows */}
              <line x1="26.5" y1="22.5" x2="30.5" y2="23.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              <line x1="33.5" y1="23.5" x2="37.5" y2="22.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              {/* Alert round eyes */}
              <circle cx="28.5" cy="26" r="2" fill="currentColor" />
              <circle cx="35.5" cy="26" r="2" fill="currentColor" />
              {/* Neutral steady mouth */}
              <line x1="30" y1="32" x2="34" y2="32" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              {/* Triangle Warning Badge */}
              <polygon
                points="49,38 57,54 41,54"
                fill="currentColor"
                stroke="var(--bg-primary, #ffffff)"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
              <line x1="49" y1="43" x2="49" y2="48" stroke="var(--bg-primary, #ffffff)" strokeWidth="2" strokeLinecap="round" />
              <circle cx="49" cy="51" r="1" fill="var(--bg-primary, #ffffff)" />
            </g>
          )}

          {/* --- ERROR --- */}
          {state === "error" && (
            <g>
              {/* Concerned sympathetic eyebrows */}
              <path d="M26.5 24L30.5 22.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              <path d="M33.5 22.5L37.5 24" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              {/* Caring attentive eyes */}
              <circle cx="28.5" cy="26" r="1.8" fill="currentColor" />
              <circle cx="35.5" cy="26" r="1.8" fill="currentColor" />
              {/* Soft concerned curve mouth */}
              <path
                d="M29.5 33C31 31.5 33 31.5 34.5 33"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              {/* Circular Alert Badge */}
              <circle cx="49" cy="47" r="8" fill="currentColor" />
              <line x1="49" y1="42.5" x2="49" y2="47.5" stroke="var(--bg-primary, #ffffff)" strokeWidth="2.2" strokeLinecap="round" />
              <circle cx="49" cy="51" r="1.1" fill="var(--bg-primary, #ffffff)" />
            </g>
          )}

          {/* --- OFFLINE --- */}
          {state === "offline" && (
            <g>
              {/* Calm resting eyes (closed sleep line) */}
              <path
                d="M26.5 26.5C28 27.5 30 27.5 30.5 26.5"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              <path
                d="M33.5 26.5C34 27.5 36 27.5 37.5 26.5"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              {/* Neutral rest mouth */}
              <line x1="30" y1="32" x2="34" y2="32" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              {/* Cloud with Slash Badge */}
              <circle cx="49" cy="47" r="8" fill="currentColor" />
              <path
                d="M45 48.5C44.5 48.5 44 48 44 47.5C44 46.5 45 45.5 46 45.5C46.3 44.5 47.5 43.5 49 43.5C50.5 43.5 51.5 44.5 52 45.5C53 45.5 54 46.5 54 47.5C54 48.5 53 48.5 52 48.5H45Z"
                stroke="var(--bg-primary, #ffffff)"
                strokeWidth="1.2"
                fill="none"
              />
              <line x1="43" y1="53" x2="55" y2="41" stroke="var(--bg-primary, #ffffff)" strokeWidth="2" strokeLinecap="round" />
            </g>
          )}

          {/* --- PRIVACY --- */}
          {state === "privacy" && (
            <g>
              {/* Peaceful secure closed eyes */}
              <path
                d="M26.5 26C28 27 30 27 30.5 26"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              <path
                d="M33.5 26C34 27 36 27 37.5 26"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              {/* Gentle serene smile */}
              <path
                d="M30 31.5C31 32.5 33 32.5 34 31.5"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              {/* Shield / Privacy Lock Badge */}
              <circle cx="49" cy="47" r="8" fill="currentColor" />
              <path
                d="M49 42L45 44V47C45 50 49 52 49 52C49 52 53 50 53 47V44L49 42Z"
                fill="var(--bg-primary, #ffffff)"
                stroke="var(--bg-primary, #ffffff)"
                strokeWidth="1"
              />
              <circle cx="49" cy="46" r="1.1" fill="currentColor" />
              <line x1="49" y1="47.5" x2="49" y2="49.5" stroke="currentColor" strokeWidth="1.2" />
            </g>
          )}
        </g>
      </svg>

      {/* Optional visible text label / badge */}
      {showLabel && (
        <span
          className="pfvb-agent-label"
          style={{
            fontSize: variant === "compact" ? "0.8rem" : variant === "hero" ? "1.05rem" : "0.9rem",
            fontWeight: 600,
            letterSpacing: "0.02em",
            lineHeight: 1.2,
          }}
        >
          {statusText}
        </span>
      )}
    </div>
  );
}

export default AgentExpression;
