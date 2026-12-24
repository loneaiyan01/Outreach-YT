# Outreach-YT CRM

Zero-dependency Python + HTML outreach lead tracker (`crm_server.py` + `outreach_lead_tracker.html`).

## Run Locally

On Windows, double-click **`Launch CRM.bat`**, or run:

```bash
python crm_server.py
```

Opens at `http://127.0.0.1:8765` and saves directly to `data/crm_data.json` with daily snapshots in `data/backups/`.

## Cloud Hosting (Railway)

When deployed on Railway, `crm_server.py` automatically runs in cloud mode when `PORT` is set:

- **Persistent storage**: Set `CRM_DATA_DIR=/data` with a Railway Volume mounted at `/data`. On first boot, the volume is seeded from `data/crm_data.json` in this repo.
- **Password protection**: Set `CRM_USERNAME` (default `admin`) and `CRM_PASSWORD` in Railway environment variables to enable HTTP Basic Auth. `/api/health` stays unauthenticated for Railway healthchecks.
- **Auto-deploy**: Any code changes pushed to GitHub automatically trigger a Railway redeploy. Live lead edits are saved directly to the Railway Volume (not committed back to GitHub).

## Syncing Local & Railway Directly

1. **Live CRM data (`Launch CRM.bat` → Railway)**:
   - Copy `.env.example` to `.env.local` (gitignored) and set your Railway `CRM_PASSWORD`.
   - Whenever you run `Launch CRM.bat`, all loads and saves go directly to `https://outreach-crm-production-bc5f0747.up.railway.app/api/data`.
   - `data/crm_data.json` is automatically updated as a local backup snapshot on every successful load/save.
2. **Code / HTML updates (`Deploy to Railway.bat` → GitHub → Railway)**:
   - Double-click **`Deploy to Railway.bat`** after editing `crm_server.py`, `outreach_lead_tracker.html`, or other code/config files.
   - It stages only code/HTML changes (excluding `data/crm_data.json` and `.env*`), commits, and pushes to `origin/main`, triggering Railway's automatic deploy.

## Moving to a New Laptop

```bash
git clone <your-private-repo-url>
cd Outreach-YT
python crm_server.py
```
