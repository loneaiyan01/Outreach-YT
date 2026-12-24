FROM python:3.12-slim

WORKDIR /app

# Copy only runtime application files (plus initial seed data snapshot)
COPY crm_server.py outreach_lead_tracker.html ./
COPY vendor/ ./vendor/
COPY data/crm_data.json data/note_repair_20261225.json ./data/

ENV PYTHONUNBUFFERED=1
CMD ["python3", "crm_server.py"]
