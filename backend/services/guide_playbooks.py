"""Curated step-by-step playbooks for the Portal Guide feature.

Each playbook is the offline, always-available skeleton of a government
process. The Gemini screen analysis (routers/guide.py) matches what the user
is actually looking at against these steps, so the static text here is the
source of truth and the vision model only locates the user inside it.

Sensitive steps (OTP, password, PIN, uploading personal documents) carry
`sensitive: True`. The frontend must never auto-fill or accept these values
through PFVB — the user types/uploads them personally, with an explicit
confirmation gate. Playbook text is never sent verbatim as a spoken cue for
sensitive steps without the security reminder attached.

Step text is stored in English and Hindi (the two widest-reach languages);
Marathi and Tamil spoken guidance comes from the Gemini analysis pass, which
responds natively in the selected language. The frontend falls back to
English for static step text when no Hindi is available.
"""

from __future__ import annotations

# Fields validated on every step so a typo in a future edit cannot silently
# break the /api/guide contract.
_REQUIRED_STEP_KEYS = {"n", "title", "detail"}
_LANG_KEYS = {"title_hi", "detail_hi"}

PLAYBOOKS: dict[str, dict] = {
    "aadhaar-address-update": {
        "name": "Aadhaar address update",
        "name_hi": "आधार पर पता बदलें",
        "description": "Change the address printed on your Aadhaar card, online, using myAadhaar.",
        "portal_url": "https://myaadhaar.uidai.gov.in",
        "documents": ["Aadhaar number or Aadhaar card", "Address proof in your name (electricity bill, rent agreement, bank passbook, etc.)"],
        "documents_hi": ["आधार नंबर या आधार कार्ड", "आपके नाम का पते का प्रमाण (बिजली बिल, किराया लेख, बैंक पासबुक आदि)"],
        "fee": "₹75 for standalone demographic/address update (separate online POI/POA document-update service is free until June 14, 2027)",
        "steps": [
            {"n": 1, "title": "Open the myAadhaar portal", "detail": "Go to myaadhaar.uidai.gov.in in any browser. The page has a blue header with the UIDAI logo.",
             "title_hi": "myAadhaar पोर्टल खोलें", "detail_hi": "किसी भी ब्राउज़र में myaadhaar.uidai.gov.in खोलें। पेज पर नीले रंग का हेडर और UIDAI का लोगो है।"},
            {"n": 2, "title": "Log in with Aadhaar + OTP", "detail": "Tap 'Login', type your 12-digit Aadhaar number yourself, solve the captcha, then tap 'Send OTP'. The OTP comes on your Aadhaar-registered mobile. Type the OTP yourself — never tell it to anyone, and PFVB will never ask for it.",
             "title_hi": "आधार और OTP से लॉग इन करें", "detail_hi": "'Login' दबाएँ, अपना 12 अंकों का आधार नंबर स्वयं भरें, कैप्चा हल करें, फिर 'Send OTP' दबाएँ। OTP आपके पंजीकृत मोबाइल पर आता है। OTP स्वयं भरें — यह किसी को न बताएँ, PFVB भी कभी नहीं पूछेगा।", "sensitive": True},
            {"n": 3, "title": "Choose 'Update Address'", "detail": "On the Services page, find the box named 'Update Address in Aadhaar' and tap it.",
             "title_hi": "'Update Address' चुनें", "detail_hi": "सेवाओं के पेज पर 'Update Address in Aadhaar' नाम का बॉक्स खोजें और उसे दबाएँ।"},
            {"n": 4, "title": "Fill the new address", "detail": "Type the new address exactly as it appears on your address-proof document. Every field marked with a red star is compulsory.",
             "title_hi": "नया पता भरें", "detail_hi": "नया पता बिल्कुल वैसे भरें जैसा पते के प्रमाण पर लिखा है। लाल तारे वाला हर खाना भरना ज़रूरी है।"},
            {"n": 5, "title": "Upload the address proof", "detail": "Upload a clear photo or scan of the address proof — the whole document, all four corners visible, under 2 MB. The upload stays under your control: choose the file yourself and check it is the right one before tapping Upload.",
             "title_hi": "पते का प्रमाण अपलोड करें", "detail_hi": "पते के प्रमाण की साफ़ फोटो या स्कैन अपलोड करें — पूरा दस्तावेज़, चारों कोने दिखते हुए, 2 MB से कम। फ़ाइल स्वयं चुनें और Upload दबाने से पहले जाँच लें।", "sensitive": True},
            {"n": 6, "title": "Confirm and submit", "detail": "Read the address shown on screen once more, tick the declaration box, and tap Submit only when you are sure. After confirming, you get an Update Request Number (URN) — save it to track status.",
             "title_hi": "जाँचें और जमा करें", "detail_hi": "स्क्रीन पर दिखा पता एक बार और पढ़ें, घोषणा का बॉक्स टिक करें, और पक्का होने पर ही Submit दबाएँ। Submit के बाद एक URN नंबर मिलता है — उसे संभाल कर रखें।", "confirm": True},
        ],
    },
    "ration-card-new": {
        "name": "New ration card",
        "name_hi": "नया राशन कार्ड",
        "description": "Apply for a new ration card in your state, online.",
        "portal_url": "https://nfsa.gov.in (state portal linked from here)",
        "documents": ["Aadhaar of all family members", "Address proof", "Passport photos", "Income certificate (some states)"],
        "documents_hi": ["सभी परिवार के सदस्यों का आधार", "पते का प्रमाण", "पासपोर्ट फोटो", "आय प्रमाणपत्र (कुछ राज्यों में)"],
        "fee": "Varies by state; many states charge a small printing fee",
        "steps": [
            {"n": 1, "title": "Open your state's food & supplies portal", "detail": "Every state runs its own ration-card portal. From nfsa.gov.in, choose your state to reach the correct one. PFVB's screen reader can confirm which portal you are on.",
             "title_hi": "अपने राज्य का खाद्य एवं आपूर्ति पोर्टल खोलें", "detail_hi": "हर राज्य का अपना राशन कार्ड पोर्टल है। nfsa.gov.in से अपना राज्य चुनें। PFVB बता सकता है कि आप किस पोर्टल पर हैं।"},
            {"n": 2, "title": "Register a citizen account", "detail": "Tap 'New Registration' or 'Citizen Login → Sign up'. Enter your mobile number and verify the OTP that arrives. Type the OTP yourself — never share it with anyone.",
             "title_hi": "नागरिक खाता बनाएँ", "detail_hi": "'New Registration' या 'Citizen Login → Sign up' दबाएँ। मोबाइल नंबर भरें और OTP से सत्यापित करें। OTP स्वयं भरें — किसी से साझा न करें।", "sensitive": True},
            {"n": 3, "title": "Start a new ration-card application", "detail": "Find the link named 'Apply for New Ration Card' (wording varies by state) and open the form.",
             "title_hi": "नया राशन कार्ड आवेदन शुरू करें", "detail_hi": "'Apply for New Ration Card' नाम की कड़ी खोजें (राज्य अनुसार शब्द बदलते हैं) और फॉर्म खोलें।"},
            {"n": 4, "title": "Fill family details", "detail": "Add every family member's name, Aadhaar number, and relation to the head of the family. Red-star fields are compulsory.",
             "title_hi": "परिवार की जानकारी भरें", "detail_hi": "हर सदस्य का नाम, आधार नंबर और मुखिया से संबंध भरें। लाल तारे वाले खाने ज़रूरी हैं।"},
            {"n": 5, "title": "Upload documents", "detail": "Upload Aadhaar, address proof, and photos of each member, as listed. Check each file before uploading — uploads stay under your control.",
             "title_hi": "दस्तावेज़ अपलोड करें", "detail_hi": "आधार, पते का प्रमाण और सदस्यों की फोटो अपलोड करें। हर फ़ाइल Upload से पहले जाँचें — अपलोड आपके नियंत्रण में रहता है।", "sensitive": True},
            {"n": 6, "title": "Submit and save the reference number", "detail": "Review the form, then tap Submit. Save the application/reference number shown afterwards — it is needed to track the card.",
             "title_hi": "जमा करें और रेफरेंस नंबर संभालें", "detail_hi": "फॉर्म जाँचें, फिर Submit दबाएँ। बाद में दिखने वाला आवेदन/रेफरेंस नंबर संभाल कर रखें।", "confirm": True},
        ],
    },
    "mgnrega-job-card": {
        "name": "MGNREGA job card",
        "name_hi": "मनरेगा जॉब कार्ड",
        "description": "Apply for a MGNREGA job card so your household can demand paid work under the scheme.",
        "portal_url": "https://nregastrep.nic.in (state portals) — application can also be filed at the Gram Panchayat",
        "documents": ["Aadhaar of household adults", "Address/residence proof", "Bank account details"],
        "documents_hi": ["परिवार के वयस्कों का आधार", "निवास प्रमाण", "बैंक खाते की जानकारी"],
        "fee": "Free",
        "steps": [
            {"n": 1, "title": "Decide where to apply", "detail": "A job card can be applied for online on your state's NREGA portal, or by a written request at the Gram Panchayat. Online is faster; the Panchayat route needs no internet skills.",
             "title_hi": "तय करें कहाँ आवेदन करना है", "detail_hi": "जॉब कार्ड के लिए राज्य के नरेगा पोर्टल पर ऑनलाइन आवेदन करें, या ग्राम पंचायत में लिखित अनुरोध दें। ऑनलाइन तेज़ है; पंचायत मार्ग के लिए इंटरनेट की ज़रूरत नहीं।"},
            {"n": 2, "title": "Open the job-card registration form", "detail": "On the state portal, find 'Job Card Registration' or 'Apply for Job Card'.",
             "title_hi": "जॉब कार्ड पंजीकरण फॉर्म खोलें", "detail_hi": "राज्य पोर्टल पर 'Job Card Registration' या 'Apply for Job Card' खोजें।"},
            {"n": 3, "title": "Fill household details", "detail": "Enter the household head's name, village, and the names, ages, and Aadhaar numbers of adult members who want work.",
             "title_hi": "परिवार की जानकारी भरें", "detail_hi": "परिवार मुखिया का नाम, गाँव, और काम चाहने वाले वयस्क सदस्यों के नाम, उम्र व आधार नंबर भरें।"},
            {"n": 4, "title": "Upload documents and submit", "detail": "Upload Aadhaar copies and a residence proof, check each file, then submit. You control every upload — verify before confirming.",
             "title_hi": "दस्तावेज़ अपलोड कर जमा करें", "detail_hi": "आधार की प्रतियाँ व निवास प्रमाण अपलोड करें, हर फ़ाइल जाँचें, फिर जमा करें। हर अपलोड आपके नियंत्रण में है।", "sensitive": True, "confirm": True},
            {"n": 5, "title": "Wait for verification, collect the card", "detail": "The Gram Panchayat verifies within 15 days. The job card appears on the public NREGA site with a registration number — note it down.",
             "title_hi": "सत्यापन की प्रतीक्षा करें, कार्ड लें", "detail_hi": "ग्राम पंचायत 15 दिनों में सत्यापन करती है। जॉब कार्ड सार्वजनिक नरेगा साइट पर पंजीकरण संख्या के साथ दिखता है — उसे नोट करें।"},
        ],
    },
    "income-certificate": {
        "name": "Income / caste / domicile certificate",
        "name_hi": "आय / जाति / निवास प्रमाणपत्र",
        "description": "Apply for the certificate your state issues (income, caste, or domicile) — usually needed for scholarships, quotas, and schemes.",
        "portal_url": "State e-District portal (edistrict.<state>.gov.in) or your state's unified service portal",
        "documents": ["Aadhaar", "Address proof", "Self-declaration or affidavit", "Ration card (often)", "Existing caste certificate for renewal (if any)"],
        "documents_hi": ["आधार", "पते का प्रमाण", "स्वयं घोषणा या शपथ पत्र", "राशन कार्ड (प्रायः)", "नवीनीकरण हेतु पुराना जाति प्रमाणपत्र (यदि हो)"],
        "fee": "Small state fee, typically ₹20–₹50",
        "steps": [
            {"n": 1, "title": "Open the e-District portal of your state", "detail": "Search 'e-District' plus your state's name, or use your state's service portal. PFVB can read the screen and confirm you are on the right site.",
             "title_hi": "अपने राज्य का ई-डिस्ट्रिक्ट पोर्टल खोलें", "detail_hi": "'e-District' और अपने राज्य का नाम खोजें, या राज्य के सेवा पोर्टल का उपयोग करें। PFVB स्क्रीन पढ़कर पुष्टि कर सकता है।"},
            {"n": 2, "title": "Register and log in", "detail": "Create an account with your mobile number and verify the OTP yourself — never share the OTP with anyone. Then log in.",
             "title_hi": "पंजीकरण कर लॉग इन करें", "detail_hi": "मोबाइल नंबर से खाता बनाएँ और OTP स्वयं भरकर सत्यापित करें — OTP किसी से साझा न करें। फिर लॉग इन करें।", "sensitive": True},
            {"n": 3, "title": "Choose the certificate service", "detail": "In the list of services, tap 'Apply for Income/Caste/Domicile Certificate' — pick exactly the one you need.",
             "title_hi": "प्रमाणपत्र सेवा चुनें", "detail_hi": "सेवाओं की सूची में 'Apply for Income/Caste/Domicile Certificate' चुनें — ठीक वही जो आपको चाहिए।"},
            {"n": 4, "title": "Fill the application form", "detail": "Enter your personal details and the declaration values (e.g., yearly income) exactly as in your proofs.",
             "title_hi": "आवेदन फॉर्म भरें", "detail_hi": "अपनी जानकारी और घोषणा मूल्य (जैसे वार्षिक आय) ठीक अपने प्रमाणों जैसे भरें।"},
            {"n": 5, "title": "Upload documents and pay the fee", "detail": "Upload the listed documents yourself, checking each file. If the portal asks for payment, pay only on the official government gateway (never a personal UPI ID) — PFVB will tell you what the screen should look like.",
             "title_hi": "दस्तावेज़ अपलोड कर शुल्क भरें", "detail_hi": "सूचीबद्ध दस्तावेज़ स्वयं अपलोड करें, हर फ़ाइल जाँचें। शुल्क माँगने पर केवल सरकारी गेटवे पर भुगतान करें (कभी निजी UPI ID पर नहीं)।", "sensitive": True},
            {"n": 6, "title": "Submit and download later", "detail": "Submit the form and save the acknowledgement number. The certificate is issued after verification and can be downloaded from the same portal.",
             "title_hi": "जमा करें, बाद में डाउनलोड करें", "detail_hi": "फॉर्म जमा करें और पावती नंबर संभालें। सत्यापन के बाद प्रमाणपत्र उसी पोर्टल से डाउनलोड होता है।", "confirm": True},
        ],
    },
    "pension-application": {
        "name": "Old-age / widow / disability pension",
        "name_hi": "वृद्धावस्था / विधवा / दिव्यांग पेंशन",
        "description": "Apply for a social-security pension under your state's scheme (NSAP or state pension board).",
        "portal_url": "State social welfare / e-District portal",
        "documents": ["Aadhaar", "Age proof (birth certificate / school certificate)", "Income certificate", "Bank passbook", "Disability or death certificate, as applicable"],
        "documents_hi": ["आधार", "आयु प्रमाण (जन्म/विद्यालय प्रमाणपत्र)", "आय प्रमाणपत्र", "बैंक पासबुक", "लागू हो तो दिव्यांगता या मृत्यु प्रमाणपत्र"],
        "fee": "Free in most states",
        "steps": [
            {"n": 1, "title": "Open the social welfare / e-District portal", "detail": "Use your state's social welfare department or e-District portal. Ask PFVB to read the screen to confirm the site name before entering anything.",
             "title_hi": "समाज कल्याण / ई-डिस्ट्रिक्ट पोर्टल खोलें", "detail_hi": "राज्य के समाज कल्याण विभाग या ई-डिस्ट्रिक्ट पोर्टल का उपयोग करें। कुछ भरने से पहले PFVB से स्क्रीन पढ़वाकर साइट की पुष्टि करें।"},
            {"n": 2, "title": "Log in or register", "detail": "Register with your mobile number if needed; type any OTP yourself and never share it.",
             "title_hi": "लॉग इन या पंजीकरण करें", "detail_hi": "ज़रूरत हो तो मोबाइल नंबर से पंजीकरण करें; OTP स्वयं भरें और किसी से साझा न करें।", "sensitive": True},
            {"n": 3, "title": "Pick the correct pension scheme", "detail": "Choose old-age, widow, or disability pension as per your eligibility — the screen names the scheme; PFVB can read it aloud.",
             "title_hi": "सही पेंशन योजना चुनें", "detail_hi": "पात्रता अनुसार वृद्धावस्था, विधवा या दिव्यांग पेंशन चुनें — स्क्रीन पर योजना का नाम होता है; PFVB उसे बोलकर सुना सकता है।"},
            {"n": 4, "title": "Fill details and upload documents", "detail": "Fill the form from your documents and upload each file yourself, checking it before upload.",
             "title_hi": "जानकारी भरें और दस्तावेज़ अपलोड करें", "detail_hi": "अपने दस्तावेज़ों से फॉर्म भरें और हर फ़ाइल स्वयं जाँचकर अपलोड करें।", "sensitive": True},
            {"n": 5, "title": "Submit and save the application number", "detail": "Submit and note the application number. Sanction status can be tracked on the same portal.",
             "title_hi": "जमा करें और आवेदन नंबर संभालें", "detail_hi": "जमा करें और आवेदन नंबर नोट करें। स्वीकृति की स्थिति उसी पोर्टल पर देखी जा सकती है।", "confirm": True},
        ],
    },
    "pm-kisan": {
        "name": "PM-KISAN farmer benefit",
        "name_hi": "पीएम-किसान किसान लाभ",
        "description": "Register for PM-KISAN ₹6,000-per-year support, or check and fix your beneficiary status.",
        "portal_url": "https://pmkisan.gov.in",
        "documents": ["Aadhaar", "Land records (khatauni / 7-12)", "Bank passbook"],
        "documents_hi": ["आधार", "भूमि रिकॉर्ड (खतौनी / 7-12)", "बैंक पासबुक"],
        "fee": "Free",
        "steps": [
            {"n": 1, "title": "Open pmkisan.gov.in", "detail": "Go to pmkisan.gov.in. Genuine links appear in the 'Farmers Corner' section on the home page.",
             "title_hi": "pmkisan.gov.in खोलें", "detail_hi": "pmkisan.gov.in खोलें। असली कड़ियाँ होम पेज के 'Farmers Corner' भाग में होती हैं।"},
            {"n": 2, "title": "Choose 'New Farmer Registration' or 'Beneficiary Status'", "detail": "For a first application pick 'New Farmer Registration'; to check an existing one pick 'Beneficiary Status'. PFVB can confirm which box you are pointing at.",
             "title_hi": "'New Farmer Registration' या 'Beneficiary Status' चुनें", "detail_hi": "पहला आवेदन हो तो 'New Farmer Registration'; मौजूदा स्थिति देखने के लिए 'Beneficiary Status' चुनें।"},
            {"n": 3, "title": "Enter Aadhaar and land details", "detail": "Type your Aadhaar number and land-record details exactly as in the records. Type them yourself — never dictate an Aadhaar number or OTP to anyone offering 'help'.",
             "title_hi": "आधार और भूमि विवरण भरें", "detail_hi": "आधार नंबर और भूमि रिकॉर्ड की जानकारी ठीक रिकॉर्ड जैसी भरें। स्वयं भरें — किसी 'मदद' के बहाने आधार या OTP किसी को न बताएँ।", "sensitive": True},
            {"n": 4, "title": "Verify with the OTP yourself", "detail": "The OTP arrives on your Aadhaar-linked mobile. Type it yourself; PFVB will never ask to hear it.",
             "title_hi": "OTP स्वयं भरकर सत्यापित करें", "detail_hi": "OTP आधार से जुड़े मोबाइल पर आता है। स्वयं भरें; PFVB कभी OTP नहीं सुनेगा।", "sensitive": True},
            {"n": 5, "title": "Submit and save the registration number", "detail": "Submit the form and save the registration/reference number for tracking.",
             "title_hi": "जमा करें और पंजीकरण नंबर संभालें", "detail_hi": "फॉर्म जमा करें और पंजीकरण/रेफरेंस नंबर संभालें।", "confirm": True},
        ],
    },
}


def get_playbook(service_id: str) -> dict | None:
    return PLAYBOOKS.get(service_id)


def list_services() -> list[dict]:
    """Summaries for the service-picker grid (no steps)."""
    services = []
    for service_id, pb in PLAYBOOKS.items():
        services.append(
            {
                "id": service_id,
                "name": pb["name"],
                "name_hi": pb["name_hi"],
                "description": pb["description"],
                "documents": pb["documents"],
                "fee": pb["fee"],
                "total_steps": len(pb["steps"]),
                "sensitive_steps": sum(1 for s in pb["steps"] if s.get("sensitive")),
            }
        )
    return services


def steps_for_prompt(service_id: str) -> str:
    """Compact English step list handed to the vision model as ground truth."""
    pb = PLAYBOOKS[service_id]
    lines = []
    for step in pb["steps"]:
        flags = []
        if step.get("sensitive"):
            flags.append("SENSITIVE (OTP/password/upload — user must do it personally)")
        if step.get("confirm"):
            flags.append("CONFIRM before submit")
        suffix = f" [{'; '.join(flags)}]" if flags else ""
        lines.append(f"Step {step['n']}: {step['title']} — {step['detail']}{suffix}")
    return "\n".join(lines)
