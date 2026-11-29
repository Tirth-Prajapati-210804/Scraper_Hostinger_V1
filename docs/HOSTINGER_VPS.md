# Hostinger VPS Deployment

This project is VPS-ready with Docker Compose. The simplest path is:

- keep the frontend on Vercel and move only the backend + database to the VPS, or
- run the full stack with Docker Compose on the VPS

For this repo, Docker Compose is the safest path. Production collection uses **Scrape.do** (KAYAK Poll transport) as the primary provider, with **ScrapingBee** kept configured as a fallback.

## Recommended VPS size

Minimum practical size for this scraper:

- `4 GB RAM` if usage is light
- `8 GB RAM` recommended for concurrent multi-city runs

## Files used

- `docker-compose.yml`
- `docker-compose.hostinger.yml`
- `backend/Dockerfile`
- `frontend/Dockerfile`
- `frontend/nginx.conf`
- `backend/.env`
- `.env.hostinger`

## 1. Prepare the VPS

SSH into the server and install Docker + Compose plugin.

Ubuntu/Debian example:

```bash
sudo apt update
sudo apt install -y ca-certificates curl gnupg
sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
sudo chmod a+r /etc/apt/keyrings/docker.gpg
echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu \
  $(. /etc/os-release && echo \"$VERSION_CODENAME\") stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

Optional but recommended:

```bash
sudo usermod -aG docker $USER
newgrp docker
```

## 2. Upload the repo

```bash
git clone https://github.com/Tirth-Prajapati-210804/Sc-new-free-Scraper.git
cd Sc-new-free-Scraper
```

## 3. Create env files

Backend app env:

```bash
cp backend/.env.example backend/.env
```

Hostinger/VPS overlay env:

```bash
cp .env.hostinger.example .env.hostinger
```

Set these values before starting:

- `DB_PASSWORD`
- `JWT_SECRET_KEY`
- `ADMIN_EMAIL`
- `ADMIN_PASSWORD`
- `SCRAPEDO_API_KEY` (single Scrape.do API token)
- `SCRAPINGBEE_API_KEY` (optional fallback key)
- `CORS_ORIGINS`
- `ALLOWED_HOSTS`
- `PROVIDER_CONCURRENCY_LIMIT`

Important:

- Scrape.do is the primary provider (`SCRAPEDO_ENABLED=true`, `SCRAPEDO_MODE=kayak_poll`).
- ScrapingBee remains available as an automatic fallback if `SCRAPINGBEE_API_KEY` is configured.
- Leave `SCRAPEDO_COUNTRY_CODE` and `SCRAPINGBEE_COUNTRY_CODE` blank in production so each route group's market selects the KAYAK locale and proxy country.
- Credit protection defaults: `SCRAPE_MAX_ERROR_ATTEMPTS=1` (1 failed retry before skipping a date), `SCRAPE_ERROR_CAP_SINCE` (only counts failures after the rollover timestamp), `SCRAPE_MAX_DAYS_AHEAD=325` (KAYAK's live schedule horizon), and automatic run halt after 3 consecutive KAYAK security checks (`ProviderBlockedError`).

## 4. Start the stack

```bash
docker compose --env-file .env.hostinger -f docker-compose.yml -f docker-compose.hostinger.yml up -d --build
```

This starts:

- Postgres
- FastAPI backend
- React frontend served by nginx

## 5. Check health

```bash
docker compose --env-file .env.hostinger -f docker-compose.yml -f docker-compose.hostinger.yml ps
docker compose --env-file .env.hostinger -f docker-compose.yml -f docker-compose.hostinger.yml logs backend --tail=200
docker compose --env-file .env.hostinger -f docker-compose.yml -f docker-compose.hostinger.yml logs frontend --tail=100
curl http://localhost/health
curl http://localhost/health/ready
```

## 6. Daily management

For code updates:

```bash
git pull
docker compose --env-file .env.hostinger -f docker-compose.yml -f docker-compose.hostinger.yml up -d --build
```

Typical commands:

```bash
docker compose --env-file .env.hostinger -f docker-compose.yml -f docker-compose.hostinger.yml ps
docker compose --env-file .env.hostinger -f docker-compose.yml -f docker-compose.hostinger.yml logs -f backend
docker compose --env-file .env.hostinger -f docker-compose.yml -f docker-compose.hostinger.yml restart backend
```

## 7. SSL / domain

Best practical setup:

- point your domain/subdomain to the VPS
- put Cloudflare in front, or
- use Hostinger DNS + reverse proxy SSL if available

## 8. Recommended live settings on VPS

- `SCRAPEDO_ENABLED=true`
- `SCRAPEDO_MODE=kayak_poll`
- `SCRAPEDO_TIMEOUT_SECONDS=120`
- `SCRAPE_MAX_ERROR_ATTEMPTS=1`
- `SCRAPE_ERROR_CAP_SINCE=2026-11-28T00:00:00Z`
- `SCRAPE_MAX_DAYS_AHEAD=325`
- `PROVIDER_TIMEOUT_SECONDS=175`
- `PROVIDER_MAX_RETRIES=1`
- `PROVIDER_CONCURRENCY_LIMIT=3`
- `PROVIDER_MIN_DELAY_SECONDS=1.0`
- `SCRAPE_BATCH_SIZE=1`
- `SCRAPE_ROUTE_PARALLELISM=3`
- `SCRAPE_DELAY_SECONDS=1.0`
