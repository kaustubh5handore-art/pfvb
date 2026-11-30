# PFVB Backend: Azure App Service Deployment & Migration Runbook

This runbook specifies the migration of the PFVB FastAPI backend from Railway to **Azure App Service (Linux)** under an **Azure for Students** subscription ($100 credit, valid through October 2027).

---

## 1. Architecture & Boundaries

```
Browser / Assistive Device
   ↓ HTTPS
Vercel Frontend (Next.js)
   ↓ HTTPS (NEXT_PUBLIC_BACKEND_URL)
Azure App Service Linux (FastAPI + Uvicorn)
   ├── Google Gemini API (Vision / Text)
   ├── Supabase Postgres (Service-role privileged PostgREST)
   └── External APIs (Twilio WhatsApp, Bhashini, Sarvam TTS)
```

### Invariants & Protection Rules:
* **Zero changes to database**: Supabase remains the single source of truth. No migrations or schema changes are made as part of this hosting transition.
* **Railway remains live**: The existing Railway backend service is **not** deleted or disabled. It serves as the immediate hot standby for rollback.
* **Vercel live configuration untouched**: The Vercel production frontend is only pointed to Azure after Azure passes all health and security probes.
* **Zero cost beyond Student Credit**: No paid Marketplace add-ons, no Azure SQL/PostgreSQL databases, and no Azure Virtual Machines are provisioned.

---

## 2. Hosting Plan Evaluation & Cost Analysis

### Tier Comparison:

| Feature / Metric | Free Tier (F1 Linux) | Basic Tier (B1 Linux) — **Recommended** |
|---|---|---|
| **Monthly Cost** | **$0.00** | **$13.14 / month** (~$0.018/hour) |
| **Compute Type** | Shared infrastructure | **Dedicated 1 vCPU, 1.75 GB RAM** |
| **Daily Compute Cap** | **60 CPU minutes/day** (app hard-stops once exceeded) | **Unlimited** (continuous 24/7 runtime) |
| **Custom Containers** | ❌ Not supported (code-only) | ✅ **Fully supported** (Docker images) |
| **"Always On" Support** | ❌ No (idles after 20m; 15–30s cold start) | ✅ **Yes** (zero cold starts for blind users) |
| **Custom Domain SSL** | ❌ No | ✅ Free managed certificate |
| **Student Credit Coverage**| Indefinite (within limits) | **7.6 months** continuous ($100 / $13.14); >1 year if paused when inactive |

### Recommendation:
* **Primary Target**: **Basic B1 (Linux)** in **Central India** or **East US** ($13.14/month).
  * Dedicates 1 vCPU and 1.75 GB RAM to the backend.
  * Allows deploying the existing `backend/Dockerfile` as a **custom container**, preserving the Debian `ffmpeg` package required for WhatsApp voice note processing.
  * Eliminates cold-start latency via "Always On" (vital for blind navigation where audio cues must be immediate).
  * Consumes $13.14/month from the $100 student credit without requiring a credit card.
* **Secondary / Smoke-Test Option**: **Free F1 (Linux)**.
  * Usable only for testing native Python code deployment (non-container).
  * Lacks `ffmpeg` and stops after 60 CPU minutes per day. Not viable for sustained evaluation or live demonstration.

---

## 3. Deployment Strategy: Custom Container vs Native Python

### Option A: Custom Container (Recommended)
* **Image Source**: Built from `backend/Dockerfile`, pushed to **GitHub Container Registry (`ghcr.io`)** or **Docker Hub** (both free).
* **Parity**: 100% byte-for-byte parity with the tested local Docker container and Railway deployment.
* **Dependencies**: `ffmpeg` is pre-baked in the image, ensuring `pydub` and WhatsApp audio conversion run without host configuration.
* **Required Setting**: `WEBSITES_PORT=8000` in Azure Application Settings.

### Option B: Native Python Runtime
* **Runtime**: Python 3.12 on Linux App Service.
* **Build System**: Azure Oryx builds dependencies from `backend/requirements.txt`.
* **Startup Command**: `uvicorn main:app --host 0.0.0.0 --port 8000`
* **Limitation**: `ffmpeg` is not present in the default Oryx image. WhatsApp voice notes fail audio conversion; all other 11 endpoints (Navigate, Ask, Document, Grievance, Guide, Identify, Simplify, Analytics, etc.) function normally.

---

## 4. Environment Variables & App Settings

Configure these in **Azure Portal → App Service → Configuration → Application Settings**:

| Setting Name | Category | Purpose |
|---|---|---|
| `WEBSITES_PORT` | Azure Runtime | Tells Azure ARR proxy to route inbound traffic to port `8000`. |
| `PORT` | Azure Runtime | Set to `8000` (matches Dockerfile `PORT:-8000`). |
| `ENVIRONMENT` | Application | Set to `production` (locks down CORS origins). |
| `FRONTEND_URL` | Security / CORS | URL of the production Vercel frontend (e.g. `https://pfvb.vercel.app`). |
| `GEMINI_API_KEY` | AI Integration | Google AI Studio key for vision navigation, document reading, and grievance processing. |
| `SUPABASE_URL` | Database | Supabase project URL (`https://<project-ref>.supabase.co`). |
| `SUPABASE_SERVICE_ROLE_KEY` | Database Auth | Trusted server key (bypasses RLS on `sessions`, `navigation_events`, `pfvb_users`, `pfvb_grievances`). |
| `SUPABASE_ANON_KEY` | Database Auth | Fallback key. |
| `PUBLIC_BASE_URL` | Edge Ingress | Public Azure HTTPS URL (`https://<app-name>.azurewebsites.net`) for Twilio signature validation. |
| `REDIS_URL` | Cache (Optional) | Optional Redis instance URL for durable rate limiting and navigation caching. |
| `TWILIO_ACCOUNT_SID` | WhatsApp (Optional) | Twilio account SID (if WhatsApp channel active). |
| `TWILIO_AUTH_TOKEN` | WhatsApp (Optional) | Twilio authentication token for webhook HMAC verification. |
| `TWILIO_WHATSAPP_NUMBER`| WhatsApp (Optional) | Twilio sender phone number. |
| `BHASHINI_USER_ID` | STT (Optional) | Indian language ASR user ID. |
| `BHASHINI_API_KEY` | STT (Optional) | Indian language ASR API key. |
| `BHASHINI_PIPELINE_ID`| STT (Optional) | Indian language ASR pipeline ID. |
| `SARVAM_API_KEY` | TTS (Optional) | Cloud voice synthesis key for Sarvam bulbul. |

---

## 5. Network & Security Settings on Azure

1. **Edge Proxy Headers**:
   * Azure Application Request Routing (ARR) terminates TLS and appends the connecting client IP to `X-Forwarded-For`.
   * `backend/middleware/security.py::get_rate_limit_identity()` reads the rightmost valid entry of `X-Forwarded-For`, correctly deriving the client IP on Azure without code changes.
2. **CORS Configuration**:
   * **Do not** configure origins in Azure Portal's built-in "CORS" blade. Leave Azure CORS empty so FastAPI's `CORSMiddleware` maintains exclusive control over exact origins and preview regex matching.
3. **Health Check**:
   * Enable in **Monitoring → Health check**.
   * Path: `/api/health`
   * Interval: 2 minutes. Unhealthy instances are automatically recycled by Azure.
4. **HTTPS Enforcement**:
   * Set **Configuration → General Settings → HTTPS Only** to `On`.

---

## 6. Step-by-Step Deployment Procedure (When Authorized)

### Step 1: Provision Azure App Service (Azure CLI)
```bash
# 1. Log in to Azure
az login

# 2. Create resource group (e.g. Central India or East US)
az group create --name rg-pfvb-prod --location centralindia

# 3. Create Basic B1 Linux App Service Plan
az appservice plan create \
  --name plan-pfvb-backend \
  --resource-group rg-pfvb-prod \
  --sku B1 \
  --is-linux

# 4. Create Web App for Containers (or Native Python 3.12)
az webapp create \
  --resource-group rg-pfvb-prod \
  --plan plan-pfvb-backend \
  --name pfvb-api-prod \
  --deployment-container-image-name ghcr.io/<org>/pfvb-backend:latest
```

### Step 2: Configure Application Settings
```bash
az webapp config appsettings set \
  --resource-group rg-pfvb-prod \
  --name pfvb-api-prod \
  --settings \
    WEBSITES_PORT=8000 \
    PORT=8000 \
    ENVIRONMENT=production \
    FRONTEND_URL="https://your-vercel-domain.vercel.app" \
    PUBLIC_BASE_URL="https://pfvb-api-prod.azurewebsites.net" \
    GEMINI_API_KEY="<secret>" \
    SUPABASE_URL="<secret>" \
    SUPABASE_SERVICE_ROLE_KEY="<secret>" \
    SUPABASE_ANON_KEY="<secret>"
```

### Step 3: Configure Container / App Features
```bash
# Enable Always On (prevents cold starts)
az webapp config set \
  --resource-group rg-pfvb-prod \
  --name pfvb-api-prod \
  --always-on true

# Redirect all HTTP to HTTPS
az webapp update \
  --resource-group rg-pfvb-prod \
  --name pfvb-api-prod \
  --https-only true
```

---

## 7. Verification & Smoke Test Protocol

Before switching production frontend traffic, verify the Azure deployment with these curl commands:

1. **Health Probe**:
   ```bash
   curl -i https://pfvb-api-prod.azurewebsites.net/api/health
   # Expected: HTTP 200, {"status": "ok", "service": "pfvb"}
   # Headers: X-Content-Type-Options: nosniff, X-Frame-Options: DENY, HSTS
   ```

2. **CORS Preflight**:
   ```bash
   curl -i -X OPTIONS https://pfvb-api-prod.azurewebsites.net/api/session/init \
     -H "Origin: https://your-vercel-domain.vercel.app" \
     -H "Access-Control-Request-Method: POST"
   # Expected: HTTP 200, access-control-allow-origin matching your Vercel URL
   ```

3. **Session Establishment**:
   ```bash
   curl -i -X POST https://pfvb-api-prod.azurewebsites.net/api/session/init \
     -H "Content-Type: application/json" \
     -d '{"session_id": "11111111-2222-3333-4444-555555555555"}'
   # Expected: HTTP 201, {"session_secret": "<token>"}
   ```

4. **Analytics Degraded Fallback**:
   ```bash
   curl -i https://pfvb-api-prod.azurewebsites.net/api/analytics/stats
   # Expected: HTTP 200, valid stats payload
   ```

---

## 8. Cutover & Zero-Downtime Rollback Plan

### Cutover Procedure:
1. Complete all verification probes against `https://pfvb-api-prod.azurewebsites.net`.
2. In Vercel Project Dashboard → *Settings* → *Environment Variables*:
   * Update `NEXT_PUBLIC_BACKEND_URL` to `https://pfvb-api-prod.azurewebsites.net`.
3. Trigger a production redeployment on Vercel.
4. Verify user flows on the live frontend (Dora voice, navigation, grievance filing).

### Immediate Rollback Procedure (Zero Risk):
* If any anomaly is observed on Azure:
  1. In Vercel Project Dashboard, change `NEXT_PUBLIC_BACKEND_URL` back to the Railway URL (`https://<railway-domain>.up.railway.app`).
  2. Redeploy the Vercel frontend (takes ~30 seconds).
  3. All user traffic instantly returns to Railway with zero downtime and zero data loss.
* Keep Railway running until Azure has demonstrated stability over at least 48 hours of continuous operation.
