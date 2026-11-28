# Running and deploying

## Local development

```bash
npm install
cp .env.example .env          # set ADMIN_KEY and JOIN_SECRET
npm run dev                   # server :2567, projector :5173, phone :5174
```

- Projector: `http://localhost:5173/#k=<ADMIN_KEY>` — the key is moved out of the address bar after load.
- Phones: scan the QR code on the projector. For real phones on your Wi-Fi, set `PHONE_URL=http://<your-laptop-LAN-IP>:5174` in `.env` first, and restart.
- Spectator (read-only big screen): `http://localhost:5173/?room=<roomId>`.

Presenter keys (Phase 1): `L` lock room · `J` open join by typed code · `Q` show/hide QR · `P` hide panel.

## Checks

```bash
npm run typecheck
npm test                      # unit tests
npm run smoke                 # real server + headless phones (BOTS=300 for a bigger crowd)
```

## Azure Container Apps (primary stage mode, DEP-1)

One container serves the phone app at `/`, the projector at `/screen/`, and the game server's WebSocket.

```bash
az login
az containerapp up \
  --name bug-swarm \
  --resource-group bug-swarm-rg \
  --location <region-near-the-venue> \
  --source . \
  --ingress external --target-port 8080 \
  --env-vars ADMIN_KEY=<presenter-key> JOIN_SECRET=<long-random-string> PHONE_URL= TRUST_PROXY=1
```

Then open `https://<app-url>/screen/#k=<presenter-key>`.

Notes:
- Keep **one replica** (`az containerapp update --name bug-swarm --resource-group bug-swarm-rg --min-replicas 1 --max-replicas 1`): rooms live in memory, so a second replica would split the crowd.
- Prefer secrets over plain env vars for `ADMIN_KEY` and `JOIN_SECRET` (`az containerapp secret set` + `secretref:`).
- For Decision (Phase 4), give the app a managed identity with access to the Foundry resource instead of an API key.
- `min-replicas 1` avoids a cold start in the middle of a talk.
