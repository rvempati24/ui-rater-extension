# Deploying the collection server on a VPS

The collection server (Next.js) is the single place every participant's data
lands: per-participant trial records under `data/participants/<PID>.json` and
task videos under `data/recordings/*.webm`. Participants point nothing at
localhost — the server URL is baked into the extension, and the only thing they
type is their participant ID.

Two VPSes are involved and they are deliberately separate:

| Host | Role |
|---|---|
| `vps-58eb87c1.vps.ovh.us` | **Collection server** — this document |
| `vps-17fe5477.vps.ovh.us` | Hosts the synthetic mind2web sites + the hosting API on :8090 |

## What's already in place

- **CORS** is open on `/api/*` (`next.config.ts`). (The extension fetches with
  host permissions, so this mostly matters for manual/browser calls.)
- **The extension has the server URL compiled in** (`extension/config.js`), so
  participants never see a URL field.
- **Admin routes are token-gated** (`middleware.ts`): `/api/reset`,
  `/api/export`, `/api/admin/*`, and `GET /api/upload-recording` require
  `STUDY_ADMIN_TOKEN`. The participant-facing routes (`tasks`, `complete-task`,
  `partial-save`, `POST /api/upload-recording`, `validate-participant`) stay
  open — they require a valid pre-seeded participant ID — so the extension needs
  no token.
- **Participant IDs are unguessable** (`P001-7f3a9c2e`). Since the extension
  carries no token, the ID *is* the credential: it's the only thing standing
  between a public URL and an open write endpoint. `config/participants.json` is
  therefore **not in git** — participants receive a copy of this repo, so a
  committed list would hand every participant everyone else's credential.
  Generate it on this server with `node scripts/generate-participant-ids.mjs`.
- **The store is sharded per participant**, so concurrent participants don't
  contend on one document and one corrupt file can't take out the study.

## Important constraints

- **Use HTTPS with no upload size cap.** Recordings POST as raw bodies to
  `/api/upload-recording` (typically 4–17MB, capped server-side at 200MB). Caddy
  auto-provisions TLS and has no default body-size limit. nginx would need
  `client_max_body_size` raised or uploads 413.
- **Disk**: budget ~10GB for a 50-participant study (25 tasks × ~8MB each), plus
  backups. Watch free space.
- **Privacy**: screen recordings and interaction traces live on this VPS —
  reflect that in consent / IRB.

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
node scripts/generate-participant-ids.mjs     # creates config/participants.json
ls config/trials-config.json                  # task list ships with the repo
mkdir -p ../data/recordings ../data/participants
```

`generate-participant-ids.mjs` refuses to overwrite an existing list without
`--force` — regenerating mid-study locks out everyone already holding an ID.

### 3. Configure

```bash
cp .env.example .env.production
# set STUDY_ADMIN_TOKEN to `openssl rand -hex 32`
# set STUDY_DATA_DIR to the absolute path of the data/ dir above
# set MIND2WEB_API_URL / MIND2WEB_API_TOKEN for synthetic mode
```

### 4. Migrate an existing single-file store (only if upgrading)

If this deployment already has a `data/results.json` from before the shard
split, convert it once:

```bash
STUDY_DATA_DIR=/home/ubuntu/ui-rater-extension/data \
  node scripts/migrate-to-shards.mjs --dry-run   # inspect
STUDY_DATA_DIR=/home/ubuntu/ui-rater-extension/data \
  node scripts/migrate-to-shards.mjs             # commit
```

It writes `data/participants/<PID>.json` and renames the original to
`results.json.pre-shard` rather than deleting it. Fresh deployments can skip
this.

### 5. Run as a service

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

### 6. HTTPS via Caddy

```bash
sudo tee /etc/caddy/Caddyfile >/dev/null <<'EOF'
vps-58eb87c1.vps.ovh.us {
    reverse_proxy 127.0.0.1:3000
}
EOF
sudo systemctl reload caddy
```

### 7. Lock down the site-hosting VPS

The collection server is the only thing that needs to reach the mind2web API, so
stop exposing it to the internet. On `vps-17fe5477`:

```bash
sudo ufw delete allow 8090/tcp                     # drop the blanket rule
sudo ufw allow from <collection-vps-ip> to any port 8090 proto tcp
```

and set `MIND2WEB_STATUS_PUBLIC=0` in its systemd unit so the status endpoint
requires the token too.

### 8. Smoke-test before any real participant

```bash
TOKEN=<your admin token>
BASE=https://vps-58eb87c1.vps.ovh.us
PID=<a T00x test id from config/participants.json>

curl -s "$BASE/api/tasks?participantId=$PID&websiteMode=real" | head -c 200
curl -s -o /dev/null -w '%{http_code}\n' "$BASE/api/export"                 # expect 401
curl -s -o /dev/null -w '%{http_code}\n' "$BASE/api/export?token=$TOKEN"    # expect 200
```

Then run one real task end-to-end with the extension and confirm
`data/participants/$PID.json` and `data/recordings/${PID}_task1.webm` appear.

## Using the admin routes

```bash
# export all results (merged from the shards)
curl -H "Authorization: Bearer $STUDY_ADMIN_TOKEN" \
  https://vps-58eb87c1.vps.ovh.us/api/export -o results.json

# download one recording
curl -H "Authorization: Bearer $STUDY_ADMIN_TOKEN" \
  "https://vps-58eb87c1.vps.ovh.us/api/upload-recording?participantId=P001-7f3a9c2e&taskIndex=1" \
  -o P001_task1.webm

# reset (destructive — deletes every participant shard)
curl -X POST -H "Authorization: Bearer $STUDY_ADMIN_TOKEN" \
  https://vps-58eb87c1.vps.ovh.us/api/reset
```

The analysis side pulls both in one step — see
`ui-rater-analysis/scripts/pull-study-data.sh`.

## Operational notes

- **Backups**: each participant's shard is snapshotted into `data/backups/` when
  they finish their run, and uploaded to Google Drive if the `GOOGLE_*` env vars
  are set. Add a cron for the whole directory as well:
  `0 * * * * rsync -a ~/ui-rater-extension/data/ ~/backups/data/`
- **Restarts are safe.** Writes are atomic (tmp + rename) and scoped to one
  participant file, so a restart mid-study can't leave a half-written shard.
