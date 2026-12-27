# Deploying Curricula AI Skill Tutor to a Linux VPS with a Custom Domain

This guide walks through deploying Curricula on **any Linux VPS** (Ubuntu, Debian, Amazon Linux, etc.) with your own custom domain (for example, `tutor.yourdomain.com`), automatic Let's Encrypt HTTPS via Caddy, and a private Discord OAuth2 login lock.

Everything runs as a single Node.js 22 container/service plus one SQLite database file — comfortable even on a **512 MB – 1 GB RAM** VPS.

---

## 1. Prerequisites & DNS Setup

1. **A Linux VPS** with a public IPv4 (and optionally IPv6) address.
2. **Firewall ports open**:
   - TCP `80` (HTTP — needed for Let's Encrypt ACME challenge and HTTPS redirects)
   - TCP `443` and UDP `443` (HTTPS + HTTP/3 via Caddy)
   - TCP `22` (SSH)
3. **DNS record configured** at your domain registrar / DNS provider (Cloudflare, Namecheap, Route 53, Porkbun, etc.):
   - Create an **`A` record** pointing `tutor.yourdomain.com` (or your apex domain) to your VPS public IPv4 address.
   - _(If using Cloudflare DNS)_: Start with **DNS Only (grey cloud)** while Caddy provisions your first Let's Encrypt certificate, or configure SSL/TLS mode to **Full (Strict)** once active.
4. Verify DNS resolves to your VPS before starting Caddy:

   ```bash
   dig +short tutor.yourdomain.com A
   ```

---

## 2. Configure Discord OAuth2 for Your Custom Domain

In production (`NODE_ENV=production`), Curricula uses Discord OAuth2 as a private login lock.

1. Open the **[Discord Developer Portal](https://discord.com/developers/applications)** and open your application (or create a new one).
2. Go to **OAuth2**:
   - Copy your **Client ID** and **Client Secret**.
   - Under **Redirects**, add your custom domain callback URL (exact match):

     ```text
     https://tutor.yourdomain.com/api/auth/discord/callback
     ```
   - Click **Save Changes**.
3. _(Recommended for private use)_ Find your **Discord User ID**:
   - In Discord: **User Settings → Advanced → Developer Mode** (ON), then right-click your profile → **Copy User ID**.
   - Put this ID into `DISCORD_ALLOWED_USER_IDS` so nobody else can sign into your instance.

> [!TIP]
> Because this deployment has its own dedicated custom domain and callback URL, leave `DISCORD_REDIRECT_URI` and `DISCORD_STATE_PREFIX` **empty** — Curricula automatically derives `${PUBLIC_BASE_URL}/api/auth/discord/callback`.

---

## 3. Get the Code onto Your VPS

SSH into your VPS and either clone the private GitHub repo **or** upload and unzip the `.zip` archive:

### Via Git (Recommended)

```bash
git clone https://github.com/jonathandlee/curricula-skill-tutor.git /opt/curricula-skill-tutor
cd /opt/curricula-skill-tutor
```

### Or via the `.zip` Archive

```bash
# From your local machine:
scp curricula-skill-tutor.zip user@YOUR_VPS_IP:/tmp/

# On your VPS:
sudo mkdir -p /opt/curricula-skill-tutor
sudo chown "$USER:$USER" /opt/curricula-skill-tutor
unzip /tmp/curricula-skill-tutor.zip -d /opt/curricula-skill-tutor
cd /opt/curricula-skill-tutor
```

---

## 4. Create Your Production `.env` File

Copy the example config and generate cryptographically strong secrets:

```bash
cd /opt/curricula-skill-tutor/apps/server
cp .env.example .env
chmod 600 .env

# Generate two 64-char hex secrets to paste into SESSION_SECRET and ENCRYPTION_KEY:
openssl rand -hex 32
openssl rand -hex 32
```

Edit `apps/server/.env` and fill in your real domain and credentials:

```env
NODE_ENV=production
PORT=8787
HOST=0.0.0.0
DATA_DIR=./data

# Your custom domain (exact origin, NO trailing slash)
PUBLIC_BASE_URL=https://tutor.yourdomain.com
ALLOWED_ORIGINS=https://tutor.yourdomain.com

# Paste the two generated secrets (>= 32 chars each)
SESSION_SECRET=<paste-first-64-hex-secret>
ENCRYPTION_KEY=<paste-second-64-hex-secret>

# Discord OAuth2 private login lock
DISCORD_CLIENT_ID=<your-discord-client-id>
DISCORD_CLIENT_SECRET=<your-discord-client-secret>
DISCORD_REDIRECT_URI=
DISCORD_STATE_PREFIX=
DISCORD_ALLOWED_USER_IDS=<your-discord-user-id>
DISCORD_REQUIRED_GUILD_ID=

# Caddy automatic Let's Encrypt HTTPS (used by Docker Compose)
APP_DOMAIN=tutor.yourdomain.com
ACME_EMAIL=you@yourdomain.com
```

> [!IMPORTANT]
> Keep a safe offline backup of `ENCRYPTION_KEY` (and `SESSION_SECRET`). User BYOK API keys stored in SQLite are encrypted with `ENCRYPTION_KEY` (or `SESSION_SECRET` if `ENCRYPTION_KEY` is blank). If you change `ENCRYPTION_KEY` later, simply re-enter your Anthropic/Gemini/OpenRouter keys in **Settings**.

---

## 5. Launch the App (Choose Your VPS Setup)

### Option A (Recommended): Docker Compose + Caddy Automatic HTTPS

Best if this VPS does not already have Nginx/Caddy bound to ports `80` and `443`. No host Node.js or pnpm installation required.

1. Install Docker & Docker Compose plugin if not already installed:

   ```bash
   curl -fsSL https://get.docker.com | sh
   sudo usermod -aG docker "$USER"
   # Log out and back in (or run `newgrp docker`)
   ```
2. Build and start both `curricula-server` and `curricula-caddy`:

   ```bash
   cd /opt/curricula-skill-tutor/apps/server
   docker compose up -d --build
   ```
3. Watch startup logs and TLS certificate issuance:

   ```bash
   docker compose logs -f
   ```
4. Verify health over HTTPS:

   ```bash
   curl -fsS https://tutor.yourdomain.com/api/health
   ```

Expected response:

```json
{ "ok": true, "version": "0.2.0", "authMode": "discord", "timestamp": "..." }
```

---

### Option B: Bare-Metal Linux (Node.js 22 + pnpm + systemd + Host Caddy)

Best if you already run Caddy natively on your VPS or prefer systemd without Docker.

1. **Install Node.js `>= 22.13` and `pnpm >= 9`**:

   ```bash
   # Example on Ubuntu/Debian (NodeSource Node 22):
   curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
   sudo apt-get install -y nodejs
   sudo corepack enable && corepack prepare pnpm@12.21.0 --activate
   ```
2. **Create the data directory** and build the workspace:

   ```bash
   sudo mkdir -p /var/lib/curricula-skill-tutor
   sudo chown "$USER:$USER" /var/lib/curricula-skill-tutor

   cd /opt/curricula-skill-tutor
   pnpm install --frozen-lockfile
   pnpm build
   ```
3. **Install the systemd service**:
   - Edit `deploy/curricula-skill-tutor.service` so `User=`, `Group=`, `WorkingDirectory=`, and `DATA_DIR=` match your VPS user and directories.
   - Install and start:

     ```bash
     sudo cp deploy/curricula-skill-tutor.service /etc/systemd/system/curricula-skill-tutor.service
     sudo systemctl daemon-reload
     sudo systemctl enable --now curricula-skill-tutor
     curl -fsS http://127.0.0.1:8787/api/health
     ```

4. **Configure host Caddy**:
   - Copy the site block from `deploy/Caddyfile.systemd` into `/etc/caddy/Caddyfile`, replace `tutor.yourdomain.com` with your real domain, then reload:

     ```bash
     sudo mkdir -p /var/log/caddy
     sudo caddy validate --config /etc/caddy/Caddyfile
     sudo systemctl reload caddy
     ```

5. **Future updates**: Run `./deploy/deploy-systemd.sh` (set `APP_DIR`/`DATA_DIR` env vars if customized).

---

### Option C: Behind an Existing Reverse Proxy (Nginx / Existing Caddy / Traefik / Cloudflare Tunnel)

If your VPS **already** serves other sites on ports `80`/`443`:

- Run **only** the `server` service bound to localhost (or run via systemd in Option B on `HOST=127.0.0.1` and `PORT=8787`, or another free port like `4200`).
- Proxy `https://tutor.yourdomain.com` to `http://127.0.0.1:8787` with streaming/buffering disabled (`flush_interval -1` in Caddy, or `proxy_buffering off;` in Nginx) and long timeouts (`proxy_read_timeout 180s;` for multi-stage Socratic + Critic LLM turns).

Example **Nginx** server block snippet:

```nginx
location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_read_timeout 180s;
}
```

---

## 6. Post-Deploy Verification Checklist

1. Open `https://tutor.yourdomain.com` in your browser — you should see the **Sign in with Discord** card over HTTPS.
2. Complete Discord sign-in — you should land on the **Map** tab with the starter _Mechanistic Interpretability_ curriculum loaded.
3. Open **Settings** (gear icon), paste your **Anthropic**, **Google Gemini**, and/or **OpenRouter** API key, choose your Tutor / Critic / Generator models, and save.
4. _(Optional)_ Install as a mobile PWA:
   - **iOS Safari**: Share → **Add to Home Screen**
   - **Android Chrome**: Menu → **Install app**

---

## 7. Optional: Migrating Existing SQLite Data from an Older Server

Because SQLite runs in WAL mode (`curricula.db` + `-wal` + `-shm`), **do not** just copy `curricula.db` while the old server is writing without checkpointing first.

1. **Create a clean, self-contained snapshot on the old server** (consolidates WAL cleanly without stopping the app):

   ```bash
   node -e '
     const { DatabaseSync } = require("node:sqlite");
     const db = new DatabaseSync("/path/to/old/curricula.db");
     db.exec("VACUUM INTO '\''/tmp/curricula-backup.db'\''");
     db.close();
   '
   ```
2. **Copy `/tmp/curricula-backup.db` to your new VPS**.
3. **Import it into the new deployment**:
   - **If using Docker Compose (Option A)**:

     ```bash
     cd /opt/curricula-skill-tutor/apps/server
     docker compose stop server
     docker compose run --rm --entrypoint sh -v /tmp/curricula-backup.db:/backup.db:ro server \
       -c "cp /backup.db /app/data/curricula.db && rm -f /app/data/curricula.db-wal /app/data/curricula.db-shm"
     docker compose start server
     ```
   - **If using systemd (Option B)**:

     ```bash
     sudo systemctl stop curricula-skill-tutor
     cp /tmp/curricula-backup.db /var/lib/curricula-skill-tutor/curricula.db
     rm -f /var/lib/curricula-skill-tutor/curricula.db-wal /var/lib/curricula-skill-tutor/curricula.db-shm
     sudo systemctl start curricula-skill-tutor
     ```

4. **BYOK key encryption note**: If you reuse the exact same `ENCRYPTION_KEY` (or `SESSION_SECRET` if `ENCRYPTION_KEY` was unset) from the old server, your saved encrypted BYOK keys decrypt automatically. If you generated fresh secrets on the new VPS, simply re-enter your API keys once in **Settings**.

---

## 8. Updating & Backups

### Updating (Docker Compose)

```bash
cd /opt/curricula-skill-tutor
git pull --ff-only origin main
cd apps/server
docker compose up -d --build
```

### Safe Live SQLite Backup (Docker Compose)

```bash
docker exec curricula-server node --disable-warning=ExperimentalWarning -e '
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync("/app/data/curricula.db");
  db.exec("VACUUM INTO '\''/app/data/curricula-backup.db'\''");
  db.close();
'
docker cp curricula-server:/app/data/curricula-backup.db "./curricula-backup-$(date +%F).db"
docker exec curricula-server rm -f /app/data/curricula-backup.db
```

---

## 9. Troubleshooting

| Symptom                                               | Likely Cause & Fix                                                                                                                                                                                                                        |
| :---------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server exits immediately on boot                      | Check `docker compose logs server` or `journalctl -u curricula-skill-tutor`. In production, `SESSION_SECRET` (`>= 32` chars), `DISCORD_CLIENT_ID`, and `DISCORD_CLIENT_SECRET` are mandatory, and `ALLOWED_ORIGINS` must not contain `*`. |
| Discord returns *"Invalid OAuth2 redirect_uri"*       | Ensure `https://<your-domain>/api/auth/discord/callback` is listed verbatim under **Discord Developer Portal → OAuth2 → Redirects** and matches `PUBLIC_BASE_URL` (no trailing slash).                                                    |
| _"This Discord account is not authorized"_            | Your numeric Discord User ID is missing from `DISCORD_ALLOWED_USER_IDS` in `apps/server/.env`.                                                                                                                                            |
| Caddy fails to issue TLS certificate                  | Confirm ports `80` and `443` are open in your VPS firewall/security group, no other web server is bound to them, and your DNS `A` record points to the VPS IP.                                                                            |
| API requests time out during Tutor / Oral Check turns | Multi-stage Tutor + Critic + Revision calls can take 20–60s on strong/thinking models; ensure any upstream proxy (Nginx, Cloudflare) allows at least `120s–180s` read timeout.                                                            |
