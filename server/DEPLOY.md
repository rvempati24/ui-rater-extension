# Deploying the collection server on a VPS

The collection server (Next.js) stores participant results (`data/results.json`)
and video recordings (`data/recordings/*.webm`). Hosting it on a shared VPS lets
the extension connect to one URL so participants don't run a local server.

## What's already in place

- **CORS** is open on `/api/*` (`next.config.ts`), so the extension can call it
  from any machine.
- The extension has a **Server URL** field (popup) and `<all_urls>` host
  permission, so participants just point it at the VPS.
- **Admin routes are token-gated** (`middleware.ts`): `/api/reset`,
  `/api/export`, `/api/admin/*` require `STUDY_ADMIN_TOKEN`. The
  participant-facing routes (`complete-task`, `upload-recording`, `tasks`,
  `validate-participant`, …) stay open — they require a valid pre-seeded
  participantId, so the extension needs no token.

## Important constraints

- **Run a SINGLE instance.** The results write-lock (`lib/results.ts`
  `withResultsLock`) is in-process only. pm2 cluster mode / two instances will
  corrupt `results.json`. Use one systemd service or `pm2 start … -i 1`.
- **Use HTTPS with no upload size cap.** Recordings POST as raw bodies to
  `/api/upload-recording`. Caddy (below) auto-provisions TLS and has no default
  body-size limit. (nginx would need `client_max_body_size` raised or uploads
  413.)

## Steps

### 1. Install runtime

```bash
sudo apt update && sudo apt install -y git caddy
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
```

### 2. Clone + build

```bash
git clone <your-repo-url> ui-rater-extension
cd ui-rater-extension/server
npm ci
npm run build
```

Make sure the participant/task config is present and `data/` is writable:

```bash
ls config/participants.json config/trials-config.json   # must exist (participants are pre-seeded)
mkdir -p data/recordings
```

### 3. Configure the admin token

```bash
cp .env.example .env.production
# edit .env.production and set STUDY_ADMIN_TOKEN to `openssl rand -hex 32`
```

### 4. Run as a single service (bound to localhost, behind the proxy)

```bash
sudo tee /etc/systemd/system/ui-rater.service >/dev/null <<'EOF'
[Unit]
After=network.target
[Service]
WorkingDirectory=/home/ubuntu/ui-rater-extension/server
ExecStart=/usr/bin/npx next start -H 127.0.0.1 -p 3000
EnvironmentFile=/home/ubuntu/ui-rater-extension/server/.env.production
Restart=always
User=ubuntu
[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now ui-rater
```

### 5. HTTPS via Caddy

```bash
sudo tee /etc/caddy/Caddyfile >/dev/null <<'EOF'
vps-58eb87c1.vps.ovh.us {
    reverse_proxy 127.0.0.1:3000
}
EOF
sudo systemctl reload caddy
```

Caddy auto-provisions a Let's Encrypt cert for the public hostname. Admin routes
are already protected by the token in the app, so no basic_auth is needed — but
you can add it as belt-and-suspenders.

### 6. Point the extension at the server

Participants set the **Server URL** field to `https://vps-58eb87c1.vps.ovh.us`,
or change `DEFAULT_SERVER` in `extension/popup.js`, `extension/background.js`,
and `extension/editor.js` and reship the extension.

## Using the admin routes (now that they're gated)

```bash
# export all results
curl -H "Authorization: Bearer $STUDY_ADMIN_TOKEN" \
  https://vps-58eb87c1.vps.ovh.us/api/export -o results.json

# or in a browser (download): append the token as a query param
# https://vps-58eb87c1.vps.ovh.us/api/export?token=YOUR_TOKEN

# reset (destructive)
curl -X POST -H "Authorization: Bearer $STUDY_ADMIN_TOKEN" \
  https://vps-58eb87c1.vps.ovh.us/api/reset
```

## Operational notes

- **Back up** `data/results.json` regularly (single file). e.g. a cron job:
  `0 * * * * cp ~/ui-rater-extension/data/results.json ~/backups/results_$(date +\%Y\%m\%d\%H).json`
- **Disk**: webm recordings accumulate; watch free space.
- **Privacy**: recordings + interaction data live on the VPS — reflect that in
  consent / IRB.
