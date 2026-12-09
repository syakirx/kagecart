# KageCart — Docker Deployment Guide

Self-contained Docker deployment for **KageCart** using **`node:22-alpine`** with built-in **`node:sqlite`** (zero external database containers required).

## Prerequisites
- **Docker Engine** 24+
- **Docker Compose** v2 (`docker compose`)

---

## 1. Configure Environment (`.env`)
Copy the example environment file and customize if needed:

```bash
cp .env.example .env
```

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3456` | Host port mapped to container port `3456` |
| `APP_NAME` | `KageCart` | App name returned by `/api/health` |
| `SESSION_DAYS` | `30` | Login session cookie lifetime (days) |
| `COOKIE_SECURE` | `false` | Set to `true` **only** when accessed exclusively over HTTPS (e.g. behind HAProxy / Nginx / Cloudflare) |

---

## 2. Build & Start the Container

```bash
docker compose up -d --build
```

Verify the container is running and healthy:

```bash
docker compose ps
docker compose logs -f kagecart
curl -s http://127.0.0.1:${PORT:-3456}/api/health
```

The container uses `restart: unless-stopped`, so it automatically restarts after crashes and host reboots.

---

## 3. Persistent Data, Backups & Migration

All SQLite data (`cartpulse.db`, `-wal`, `-shm`) is persisted on the host at `./data` (mounted to `/app/data` inside the container).

- **Volume permissions:** The container runs as the non-root `node` user (`uid 1000`, `gid 1000`). If you pre-create `./data` on Linux as `root`, set ownership so the container can write to it:
  ```bash
  mkdir -p ./data && chown -R 1000:1000 ./data
  ```
- **Migrating an existing database:** Stop the old instance, copy `cartpulse.db` (and any `cartpulse.db-wal` / `cartpulse.db-shm` files) into `./data/`, ensure `1000:1000` ownership, and run `docker compose up -d`.
- **Backing up:**
  ```bash
  docker compose stop kagecart
  tar -czf kagecart-backup-$(date +%F).tar.gz ./data
  docker compose start kagecart
  ```

---

## 4. Running Behind a Reverse Proxy (HAProxy / Nginx / Cloudflare)
- Forward HTTPS traffic from your proxy to `http://<docker-host-ip>:3456` (plain HTTP to the container).
- Send the `X-Forwarded-Proto: https` header from your proxy.
- If using **Cloudflare Proxy (Orange Cloud 🟠)** on the free plan, use a 1st-level subdomain (e.g. `kagecart.yourdomain.com`) with **SSL/TLS mode = Full (strict)** or **Full**.
- Once you only access KageCart over HTTPS, you may set `COOKIE_SECURE=true` in `.env` and recreate the container (`docker compose up -d`).

---

## 5. Common Docker Commands

```bash
# View live logs
docker compose logs -f

# Restart without rebuilding
docker compose restart

# Stop and remove container (keeps ./data intact)
docker compose down

# Rebuild after code updates from parent directory
./sync-from-root.sh
docker compose up -d --build
```

---

## 6. Troubleshooting
- **`SQLITE_READONLY` / permission denied in `./data`:** Run `chown -R 1000:1000 ./data` on the Docker host and `docker compose restart`.
- **Port `3456` already in use:** Change `PORT=3457` (or any free port) in `.env` and run `docker compose up -d`.
- **Container shows `unhealthy`:** Run `docker compose logs --tail=50 kagecart` to inspect startup errors.
