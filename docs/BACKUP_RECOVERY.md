# PFVB Backup & Recovery (Phase C)

Status: **prepared, not yet enabled.** The backup workflow exists and is
safe, but it stays inert until the six secrets in
[Required configuration](#required-configuration) are added to GitHub.
Nothing in this phase changed the application, the schema, or production
data. This document is the authoritative runbook; commands were written to
be copy-pasteable but the first real dump/restore round-trip still needs the
manual setup below (this machine has no Postgres tooling or database
credentials, so the drill could not be executed during Phase C itself).

---

## 1. What exists today (verified during Phase C)

| Question | Finding |
|---|---|
| Existing backup automation | **None.** The repository had no `.github/workflows/` before Phase C. |
| Existing Supabase backups | **Cannot be verified from the repository or available tooling.** Supabase backup features depend on the project's plan and are visible only in the project dashboard. **Owner action:** Supabase Dashboard → your project → *Database* → *Backups*. If the plan is Free, expect no automated backups; paid plans add daily backups (retained ~7 days) and PITR is a separate paid add-on. **Do not assume any of these exist.** |
| PITR | Same as above — plan-gated. Layer B below does not depend on it. |
| Tables to protect | `sessions`, `navigation_events`, `pfvb_users` (incl. `session_secret_hash` digests), `pfvb_grievances` (incl. **user-submitted complaint text**) — plus any tables added later; `pg_dump` captures the whole database automatically. |
| Schema source of truth | The base schema was created directly in the Supabase dashboard and is **not** in the repository migrations (only `001_rls_hardening.sql` and `002_session_secret_hash.sql` are). The `pg_dump` archive therefore doubles as the schema snapshot — treat it as recovery material. |
| Where app secrets live | Railway (backend env vars), Vercel (frontend env). **None of the application's secrets are in Git** (`.gitignore` covers `.env`). Backups intentionally use a *different* credential: the database password, which is never used by the running app. |

## 2. Backup architecture (two layers)

**Layer A — native Supabase backups (owner decision, may be paid).**
If the Supabase plan provides daily backups and/or PITR, they cover
infrastructure-level recovery and are the fastest restore path. Verify in
Dashboard → Database → Backups. Phase C changes nothing here.

**Layer B — automated encrypted logical backups (implemented here).**
`.github/workflows/database-backup.yml` runs daily (21:30 UTC / 03:00 IST)
and on manual dispatch:

1. Exits **cleanly but does nothing** until the six secrets are configured
   (a nightly red job nobody reads is worse than an explicit skip).
2. `pg_dump --format=custom` (full schema + data, read-only — the workflow
   contains **no** step that writes to the database) plus a small
   schema-only plain-SQL dump for human inspection.
3. Verifies the archive: non-empty, `pg_restore --list` parses, and all
   four application tables are present in the listing.
4. Encrypts with **`age`** using a public key from GitHub Secrets. CI holds
   **no private key** — nobody with repo access alone can read a backup.
   The plaintext dump is deleted immediately after encryption.
5. Uploads only the encrypted archive as a **private-repo artifact**
   (deterministic name `pfvb-backup-<UTC timestamp>`, 30-day retention).

The DB password travels only as a GitHub Secret into `pg_dump`'s libpq
environment variables — it is never on a command line, never echoed
(GitHub auto-masks registered secrets), and never written to Git.

## 3. Frequency options

| Option | Fits when | Trade-off |
|---|---|---|
| Daily (implemented: 21:30 UTC) | Default for an app whose writes are small and irregular | Worst case: lose the last day of grievances |
| Twice daily | Active public use | Doubles artifact storage |
| Weekly | Pre-launch/demo only | Unacceptable once real users file grievances |

Changing frequency = edit the `cron:` line in the workflow file only.

## 4. Retention options (technical, not legal)

GitHub artifact retention is configurable per-upload (max 90 days):

| Retention | Implication |
|---|---|
| 7 days | Minimal privacy exposure; a slow-moving corruption may outlive the window |
| **30 days (implemented)** | Recommended default: covers "noticed it a week later" scenarios while limiting how long copies of grievance text exist |
| 90 days (GitHub max) | Longer corruption window; more durable copies of sensitive text |

**This is a technical backup-retention choice only.** It is **not** a
data-retention or compliance policy for PFVB itself — how long PFVB may
*keep* grievance data is a separate product/legal decision that has not
been made (and Phase C deliberately does not invent one). Backups inherit
whatever exists in production; if production data is deleted deliberately,
backups will still contain it until they expire — plan deletions with that
in mind.

## 5. Storage & security design

- Backups are **encrypted end-to-end with `age`**: CI encrypts to the
  public key; the private key lives **only** with the owner (password
  manager / offline), never in GitHub, never on a server.
- Storage target is the **private** GitHub repository's artifact store
  (`actions/upload-artifact`): not public, not served by Vercel/Railway,
  not in Git. GitHub auto-expires artifacts (30 days) and deletes the
  underlying storage; manual deletion: repository → Actions → Artifacts.
- Access: repo collaborators can *download* the encrypted artifact; only
  the `age` private key holder can read its contents. Restore capability
  therefore = collaborator + key holder (in practice: the owner).
- The workflow requests `permissions: contents: read` only, and its
  database access is read-only by construction.

## 6. Required configuration (manual — enables the first real backup)

1. **Connection secrets.** Supabase Dashboard → your project → *Connect* →
   use the **Session pooler** string (IPv4-friendly). Split it into these
   GitHub Secrets (repo → Settings → Secrets and variables → Actions):
   - `SUPABASE_PGHOST` (e.g. `aws-0-<region>.pooler.supabase.com`)
   - `SUPABASE_PGPORT` (usually `5432`)
   - `SUPABASE_PGUSER` (pooler format: `postgres.<project-ref>`)
   - `SUPABASE_PGPASSWORD` (the database password — reset it in Database
     settings if unknown; this does not affect the running app)
   - `SUPABASE_PGDATABASE` (usually `postgres`)
2. **Encryption keypair.** Locally: `age-keygen -o key.txt` →
   - `BACKUP_AGE_PUBLIC_KEY` secret = the `age1...` public line
   - keep `key.txt` **offline** (password manager); it is the only way to
     read any backup
3. Trigger the first run: Actions → *database-backup* → *Run workflow*.
   A green run with a `pfvb-backup-<stamp>` artifact = Layer B is live.
4. **Perform the first restore drill** (§7) with that artifact — a backup
   is not reliable until one has been restored.

## 7. Restore procedure (staging target only — never over production)

1. Create a **fresh disposable Supabase project** (free tier is enough) —
   this is the isolated restore target.
2. Download the encrypted artifact from Actions → Artifacts.
3. Decrypt locally (requires the age private key):
   `age -d -i key.txt -o restore.dump pfvb-backup-<stamp>.dump.age`
4. Restore into the staging project:
   `PGHOST=<staging> PGPORT=5432 PGUSER=postgres.<ref> PGPASSWORD=... \
    PGDATABASE=postgres pg_restore --no-owner --no-privileges --dbname=... restore.dump`
5. Verify the restored target:
   `PGHOST=<staging> PGPORT=... PGUSER=... PGPASSWORD=... PGDATABASE=postgres \
    ./scripts/backup/verify_restore.sh`
   It checks: all four tables exist; RLS enabled on all four application tables
   (`pfvb_users`, `pfvb_grievances`, `sessions`, `navigation_events`); policy set
   empty (deny-by-default across all tables);
   `session_secret_hash` column exists; every stored digest matches
   `^sha256$<64 hex>` (no plaintext secrets); row counts reported.
6. Run the application test suite against the restored database
   (`SUPABASE_URL`/keys pointed at the staging project):
   `cd backend && .venv/Scripts/python.exe -m pytest -q` — all 77 tests.
7. Only after a drill passes is a production recovery justified; that is a
   deliberate owner-performed cutover (e.g. pointing the Railway env vars
   at the recovered project), **never an in-place overwrite** of live data.

### CI-assisted drill (recommended once the staging project exists)

Steps 2–6 can run automatically: **Actions → database-restore-drill → Run
workflow** (dispatch-only, never scheduled). It requires five extra GitHub
Secrets — `BACKUP_AGE_PRIVATE_KEY` (pairs with the public key) and
`STAGING_PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE` pointing at the
disposable staging project — plus, optionally, `STAGING_SUPABASE_URL` and
`STAGING_SUPABASE_SERVICE_ROLE_KEY` to also run the backend suite against
the restored database. The workflow downloads the newest `pfvb-backup-*`
artifact (or a named one via the `backup_stamp` input), decrypts it in the
runner, restores into staging, and gates the run on `verify_restore.sh`.
It structurally cannot touch production: production DB credentials are not
among its inputs.

## 8. Privacy considerations

- Backup contents include **user-submitted grievance text** (subjects,
  formal complaint bodies), user identifiers (session UUIDs / WhatsApp
  numbers), analytics events, and **secret digests** (`sha256$<hex>`) —
  never plaintext session secrets (they exist only in the browser and in
  the single init response).
- Copy-lifetime: each artifact exists for 30 days, encrypted; deletion is
  automatic at expiry or manual (Actions → Artifacts).
- CI logs contain no credentials (auto-masked secrets; connection via libpq
  env vars) and no grievance content (the workflow never selects or prints
  rows).
- **Technical backup retention ≠ product/legal data retention.** Phase C
  makes no compliance claims and invents no retention policy; PFVB stores
  no special-category data by design intent, but the owner should treat
  grievance text as sensitive and decide its product-level lifetime
  separately.

## 9. What was verified vs what still needs a live run

Verified in Phase C: workflow YAML parses; scripts pass `bash -n`; the
verification SQL is static (no string-built queries); the full backend
suite passes with this phase's files present (77/77); no application code,
schema, or RLS changed.

Needs the owner's live run (§6): the first real `pg_dump` against
production credentials, and the first restore drill — this machine has no
Postgres client, Docker, or database credentials, so those steps could not
be executed here.
