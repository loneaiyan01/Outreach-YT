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

## Moving to a New Laptop

```bash
git clone <your-private-repo-url>
cd Outreach-YT
python crm_server.py
```
