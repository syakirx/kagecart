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

All SQLite data (`kagecart.db`, `-wal`, `-shm`) is persisted on the host at `./data` (mounted to `/app/data` inside the container).

- **Volume permissions:** The container runs as the non-root `node` user (`uid 1000`, `gid 1000`). If you pre-create `./data` on Linux as `root`, set ownership so the container can write to it:
  ```bash
  mkdir -p ./data && chown -R 1000:1000 ./data
  ```
- **Migrating an existing database:** Stop the old instance, copy `kagecart.db` (and any `kagecart.db-wal` / `kagecart.db-shm` files, or legacy `cartpulse.db*` files which auto-migrate on startup) into `./data/`, ensure `1000:1000` ownership, and run `docker compose up -d`.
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

# Rebuild after pulling updates
git pull
docker compose up -d --build
```

---

## 6. Troubleshooting
- **`SQLITE_READONLY` / permission denied in `./data`:** Run `chown -R 1000:1000 ./data` on the Docker host and `docker compose restart`.
- **Port `3456` already in use:** Change `PORT=3457` (or any free port) in `.env` and run `docker compose up -d`.
- **Container shows `unhealthy`:** Run `docker compose logs --tail=50 kagecart` to inspect startup errors.

---

## How to Use KageCart

### 1. Create an Account & Sign In
- Open your KageCart URL (e.g. `http://localhost:3456`).
- New users register using their **Email** (which serves as their login username), Display Name, Default Shopee Region, and Password.
- The **first user** registered on a fresh install is automatically granted **Admin** privileges.

### 2. Copy Your Server URL & Personal Sync Token
- Sign in and click **⚡ Sync Shopee** in the top bar.
- Download the companion extension (`kagecart-extension.zip`) and copy your **App Server URL** and **Personal Sync Token**.

### 3. Monitor Cart Prices & Vouchers
- On the **Cart Monitor** tab:
  - View **Est. Final Cart Total**, **Tracked Items**, **Recent Price Drops**, and **Voucher & Peak Savings**.
  - Set a **Target Price** on any item and press `Enter` or `✓` to get highlighted alerts when it hits your target.
  - Click any product title or `📈` to view its interactive **Price History Chart**.
  - Use the top-bar **`↻ Refresh`** dropdown (`Off`, `15m`, `30m`, `60m`) to automatically refresh the page and trigger the green (price drop) or red (price increase) alert banner.
  - On the **Archived** tab, use **Select All** and **🗑 Delete Selected** to mass-delete items you no longer need.

### 4. Track Spending & Export CSV
- Switch to the **Spending** tab:
  - Tabs are ordered **In Progress** *(default)* → **Paid Orders** → **Completed** → **Cancelled / Refunded**.
  - Defaults to the **current year**; use the **Year** dropdown to inspect any available year for your account or switch to **All Years**.
  - Click **⬇ Export CSV** to download your filtered spending history as a UTF-8 BOM `.csv` file ready for Excel, Apple Numbers, or Google Sheets.

### 5. Admin Management *(Admin accounts only)*
- Click the **Admin** tab to:
  - Toggle **Public Registration** between **Open** and **Closed**.
  - Manually **+ Create User** accounts (even when public registration is closed).
  - Reset user passwords (`🔑`), promote/demote admins (`🛡`/`⬇`), disable/enable accounts (`⏸`/`▶`), or delete users (`🗑`).

---

## Installing the Companion Browser Extension

First, download `kagecart-extension.zip` from **KageCart → ⚡ Sync Shopee → ⬇ Download Extension (.zip)** and **unzip it** into a permanent folder (do not delete the folder after loading it).

### Microsoft Edge *(Recommended)*
1. Open `edge://extensions` in the address bar.
2. Enable **Developer mode** (toggle in the left sidebar).
3. Click **Load unpacked**.
4. Select the **unzipped `kagecart-extension` folder** (the folder containing `manifest.json` — not the `.zip` file).
5. Click the puzzle-piece **Extensions** icon in Edge's toolbar and pin **KageCart** so the orange cart icon stays visible.

### Google Chrome *(and Brave, Arc, Vivaldi)*
1. Open `chrome://extensions` in the address bar.
2. Enable **Developer mode** (toggle in the top-right corner).
3. Click **Load unpacked**.
4. Select the **unzipped `kagecart-extension` folder** (containing `manifest.json`).
5. Click the puzzle-piece **Extensions** icon in the toolbar and pin **KageCart**.

### Mozilla Firefox
> Note: Firefox requires extensions to be signed for permanent installation on standard Firefox Release. You can load it temporarily for testing, or install permanently in **Firefox Developer Edition / Nightly** (or self-sign via Mozilla AMO).

1. Open `about:debugging#/runtime/this-firefox` in the address bar.
2. Click **Load Temporary Add-on…**.
3. Open the unzipped `kagecart-extension` folder and select **`manifest.json`**.
4. Pin **KageCart** from the Extensions toolbar menu.
   - *For permanent loading without re-adding after restart:* Use **Firefox Developer Edition** or **Firefox ESR**, open `about:config`, set `xpinstall.signatures.required` to `false`, zip the contents of `kagecart-extension/` as `kagecart.xpi`, and drag it into `about:addons`.

### Apple Safari *(macOS & iOS)*
Safari does not load unpacked `.zip` Chromium extensions directly. You have two options:

- **Option A — Convert to a Safari Web Extension (macOS with Xcode):**
  1. Install **Xcode** from the Mac App Store.
  2. In Terminal, run:
     ```bash
     xcrun safari-web-extension-converter /path/to/kagecart-extension --app-name "KageCart"
     ```
  3. Build and run the generated Xcode project once.
  4. In Safari, go to **Settings → Advanced → Show features for web developers**, then **Develop → Allow Unsigned Extensions**, and enable **KageCart** under **Settings → Extensions**.
- **Option B — Use the Built-in Bookmarklet (No Xcode needed):**
  - Open **KageCart → ⚡ Sync Shopee → Alternative: 1-Click Bookmarklet**, drag **🛒 Sync Shopee Cart** to your Safari Favorites bar, and click it while on your Shopee Cart page (note: manual sync only; allow popups for Shopee in Safari settings).
  - On **iPhone / iPad**, use **Share → Add to Home Screen** on `http://localhost:3456` to check your synced cart prices, alerts, and spending like a native app.

---

## Configuring & Running the Extension
1. Click the **KageCart** orange cart icon in your browser toolbar.
2. Enter your **KageCart Server URL** (e.g. `http://localhost:3456`) and **Personal Sync Token** (copied from KageCart → **⚡ Sync Shopee**).
3. Choose your **Shopee Region** (`MY`, `SG`, `ID`, `PH`, `TH`, `VN`) and **Auto-Check** schedule (`Every 15 min`, `30 min`, `1 hour`, `3 hours`, `6 hours`, `12 hours`, or `Manual only`).
4. Click **Save Settings**.
5. Make sure you are signed into Shopee in that browser, then:
   - Click **⚡ Sync Cart & Vouchers Now** to sync your active cart items, shop/platform vouchers, and recent orders.
   - Click **🧾 Full All-Time Orders Sync** *(run once initially, or whenever you want a full refresh)* to pull your entire multi-year Shopee purchase history (including **In Progress**, **Completed**, **Cancelled**, and **Refunded** orders) and backfill exact order dates.
