"""Hallucination Shield — a second, skeptical Gemini pass over factual claims.

Government process facts (deadlines, eligibility, fees, which office to
visit) are the highest-harm category of wrong answer PFVB can give. This
doesn't verify facts against a live database (there isn't one) — it flags
claims that sound like specific, checkable government facts so the reply
can carry a "please confirm locally" disclaimer. A safety net, not a
guarantee.
"""

import logging

from services.gemini_text import ask_text

logger = logging.getLogger("pathfinder.hallucination_shield")

_SHIELD_PROMPT = """You are a fact-risk reviewer for a government-services assistant used by \
low-literacy citizens in India. You will be shown a draft answer. Your only job is to find \
any specific, checkable claims about government processes: deadlines, dates, fee amounts, \
eligibility rules, document requirements, office names, or contact numbers.

For each such claim, decide: is this the kind of fact that changes often, varies by state, \
or that the assistant cannot be certain is current? If yes, mark it as NEEDS_VERIFICATION.

Respond ONLY in this format, nothing else:
RISK: <low|medium|high>
FLAGGED_CLAIMS: <bullet list of specific claims to verify, or "none">
"""


def review(draft_answer: str) -> dict:
    try:
        result = ask_text(_SHIELD_PROMPT, draft_answer, max_tokens=400)
    except Exception as exc:  # noqa: BLE001 — a shield failure must not break the main answer
        logger.warning("hallucination shield call failed: %s", exc)
        return {"risk": "low", "raw": ""}

    risk = "low"
    for line in result.splitlines():
        if line.strip().upper().startswith("RISK:"):
            risk = line.split(":", 1)[1].strip().lower()
    return {"risk": risk, "raw": result}


def append_disclaimer_if_needed(answer: str, review_result: dict) -> str:
    if review_result["risk"] in ("medium", "high"):
        return (
            answer
            + "\n\nPlease confirm exact deadlines, fees, and document requirements "
              "at your local government office before acting, as these can change."
        )
    return answer
