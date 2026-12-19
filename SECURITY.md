# Security

Bug Swarm is a demo game for live talks, not a production service. Still, reports are welcome.

## Reporting a problem

Please don't open a public issue for a security problem. Use GitHub's private reporting instead:
**Security → Report a vulnerability** on this repository.

## What the game protects

- **Presenter key** (`ADMIN_KEY`): creates rooms and runs presenter commands. Only the presenter has it. It goes in the URL fragment, so it is never sent to the server in a request line, and the projector removes it from the address bar.
- **Join secret** (`JOIN_SECRET`): signs phone join links and spectator links (HMAC). The server refuses to start in production if either secret is under 16 characters.
- **Phone input** is untrusted: stick vectors are clamped and rate-limited, names are made by the server, and phones see only their own data (or nearby bugs in 3D view).
- **Azure**: the game and Coach use managed identity, so no model API key lives in the cloud. The Coach has internal ingress only, plus a shared key.

## If you run your own copy

- Run `infra/deploy.sh --rotate` before each event to get a new presenter key and join secret.
- Press `L` to lock the room if the join QR code ends up online.
- Never commit `.env`. CI runs gitleaks on every push.
