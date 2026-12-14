#!/usr/bin/env bash
# Deploy Bug Swarm to Azure Container Apps (DEP-1, DEP-5, issue #12).
#
# One container: the game server also serves the projector (/screen/) and phone (/) apps.
# Colyseus keeps rooms in memory, so the app never runs more than ONE replica (max = 1).
# It scales to ZERO on its own ~5 min after the last HTTP request, so it costs ~nothing between talks.
# An open projector sends a request every 45 s, which keeps the replica up during a talk.
# Pin it on for a talk with `infra/scale.sh on` (no cold start, no surprises), back to auto with `infra/scale.sh auto`.
#
# Usage (from the repo root, after `az login`):
#   infra/deploy.sh                # first deploy or redeploy
#   infra/deploy.sh --rotate       # also make new ADMIN_KEY / JOIN_SECRET (do this per event)
#
# Settings (env vars, all optional):
#   RG=bug-swarm-rg  APP=bug-swarm  ENV_NAME=bug-swarm-env  LOCATION=eastus2
#   DECISION_RESOURCE_ID=/subscriptions/.../providers/Microsoft.CognitiveServices/accounts/<name>
#   AZURE_ENDPOINT=https://<name>.services.ai.azure.com   DEPLOYMENT_NAME=<deployment>
#   DECISION_ROLE="Cognitive Services User"
# Without the Decision settings the game still runs; key 3 plays Rules and shows FALLBACK.
#
# Coach (SPEC §6, optional): a second app, internal ingress only, 0..1 replicas, managed identity.
#   COACH_DEPLOY=1 (default; 0 skips it)   COACH_APP=bug-swarm-coach
#   COACH_DEPLOYMENT=<chat deployment, e.g. gpt-4.1-mini>  (empty = scripted model, no Azure cost)
#   COACH_AZURE_ENDPOINT / COACH_RESOURCE_ID  (Coach model on another Foundry resource; default: the Decision ones)
#   COACH_ROLE="Cognitive Services OpenAI User" (granted on COACH_RESOURCE_ID, else DECISION_RESOURCE_ID)
#   COACH_REASONING_EFFORT=minimal|low|...  (reasoning models only, e.g. gpt-5-mini; leave empty for gpt-4.1-mini)
#   COACH_TIMEOUT_MS=<ms>    (Coach's own review budget, default 7000; the game waits this + 1000 ms)
#   COACH_MAX_OUTPUT_TOKENS=<n> (default 800; reasoning tokens count against it)
#   COACH_DECIDE_SECONDS=0   (game setting, default 0 here = no time limit on A / X; the server's own default is 30)
# A failed Coach step never fails the game deploy: the game shows its offline summary instead.
set -euo pipefail

RG="${RG:-bug-swarm-rg}"
APP="${APP:-bug-swarm}"
ENV_NAME="${ENV_NAME:-bug-swarm-env}"
LOCATION="${LOCATION:-eastus2}"
DECISION_ROLE="${DECISION_ROLE:-Cognitive Services User}"
COACH_DEPLOY="${COACH_DEPLOY:-1}"
COACH_APP="${COACH_APP:-bug-swarm-coach}"
COACH_ROLE="${COACH_ROLE:-Cognitive Services OpenAI User}"
ROTATE=0; [[ "${1:-}" == "--rotate" ]] && ROTATE=1

cd "$(dirname "$0")/.."
command -v az >/dev/null || { echo "Install the Azure CLI first: https://aka.ms/azcli"; exit 1; }
az account show >/dev/null 2>&1 || { echo "Run 'az login' first."; exit 1; }
az extension add --name containerapp --upgrade --only-show-errors >/dev/null
echo "Subscription: $(az account show --query name -o tsv)"

exists=0
az containerapp show -n "$APP" -g "$RG" >/dev/null 2>&1 && exists=1

# 1. Build in Azure from the Dockerfile and create/update the app (RG, environment, ACR, Log Analytics on first run).
echo "==> Building and deploying (takes a few minutes the first time)"
az group create -n "$RG" -l "$LOCATION" -o none
az containerapp up -n "$APP" -g "$RG" --environment "$ENV_NAME" -l "$LOCATION" \
  --source . --ingress external --target-port 8080

# 2. Secrets: keep existing ones unless this is the first deploy or --rotate.
if [[ $exists == 0 || $ROTATE == 1 ]]; then
  ADMIN_KEY="$(openssl rand -hex 16)"
  JOIN_SECRET="$(openssl rand -hex 32)"
  az containerapp secret set -n "$APP" -g "$RG" -o none \
    --secrets admin-key="$ADMIN_KEY" join-secret="$JOIN_SECRET"
  echo "New presenter key generated (shown once at the end)."
fi

# 3. Settings. 0..1 replicas on an HTTP rule: scale to zero when idle, never split a room.
#    PHONE_URL empty = same origin. TRUST_PROXY=1 = one proxy hop (the Container Apps ingress).
ENV_VARS=(ADMIN_KEY=secretref:admin-key JOIN_SECRET=secretref:join-secret
  PHONE_URL= TRUST_PROXY=1 LOG_DIR=logs)
[[ -n "${AZURE_ENDPOINT:-}" ]] && ENV_VARS+=(AZURE_ENDPOINT="$AZURE_ENDPOINT")
[[ -n "${DEPLOYMENT_NAME:-}" ]] && ENV_VARS+=(DEPLOYMENT_NAME="$DEPLOYMENT_NAME")
# Coach approve window in seconds. Stage default 0: the proposal waits for A / X / the next round,
# because talks put slides between a round and the approve. Set e.g. 30 for unattended play.
ENV_VARS+=(COACH_DECIDE_SECONDS="${COACH_DECIDE_SECONDS:-0}")
# The game waits a bit longer than the Coach's own budget, so a slow review still lands.
[[ -n "${COACH_TIMEOUT_MS:-}" ]] && ENV_VARS+=(COACH_TIMEOUT_MS="$((COACH_TIMEOUT_MS + 1000))")
echo "==> Applying settings (0-1 replicas, scale to zero when idle, 1 vCPU / 2 GiB)"
az containerapp update -n "$APP" -g "$RG" -o none \
  --min-replicas 0 --max-replicas 1 --cpu 1.0 --memory 2.0Gi \
  --scale-rule-name http-wake --scale-rule-type http --scale-rule-http-concurrency 100 \
  --set-env-vars "${ENV_VARS[@]}"

# 4. Decision with managed identity (no API key in the cloud, DEP-1 / AI-7).
if [[ -n "${DECISION_RESOURCE_ID:-}" ]]; then
  echo "==> Managed identity -> '$DECISION_ROLE' on the Decision resource"
  PRINCIPAL="$(az containerapp identity assign -n "$APP" -g "$RG" --system-assigned --query principalId -o tsv)"
  az role assignment create --assignee-object-id "$PRINCIPAL" --assignee-principal-type ServicePrincipal \
    --role "$DECISION_ROLE" --scope "$DECISION_RESOURCE_ID" -o none 2>/dev/null \
    || echo "   (role already assigned, or you lack rights to assign it: ask an Owner)"
  echo "   Role assignments can take a few minutes to apply."
fi

# 5. Coach: its own app, reachable only from inside the environment. Optional and non-fatal.
deploy_coach() {
  local coach_exists=0 key principal fqdn
  az containerapp show -n "$COACH_APP" -g "$RG" >/dev/null 2>&1 && coach_exists=1
  echo "==> Coach: building apps/coach and deploying '$COACH_APP' (internal ingress)"
  az containerapp up -n "$COACH_APP" -g "$RG" --environment "$ENV_NAME" -l "$LOCATION" \
    --source apps/coach --ingress internal --target-port 8080 || return 1

  # Shared secret between the game and the Coach: new on first deploy or --rotate, else reuse.
  if [[ $coach_exists == 0 || $ROTATE == 1 ]]; then key="$(openssl rand -hex 24)"
  else key="$(az containerapp secret show -n "$COACH_APP" -g "$RG" --secret-name coach-key --query value -o tsv 2>/dev/null || true)"
       [[ -n "$key" ]] || key="$(openssl rand -hex 24)"
  fi
  az containerapp secret set -n "$COACH_APP" -g "$RG" -o none --secrets coach-key="$key" || return 1

  local cvars=(COACH_KEY=secretref:coach-key COACH_PORT=8080)
  local cendpoint="${COACH_AZURE_ENDPOINT:-${AZURE_ENDPOINT:-}}" cresource="${COACH_RESOURCE_ID:-${DECISION_RESOURCE_ID:-}}"
  if [[ -n "${COACH_DEPLOYMENT:-}" && -n "$cendpoint" ]]; then
    cvars+=(COACH_MODE=azure COACH_DEPLOYMENT="$COACH_DEPLOYMENT" COACH_AZURE_ENDPOINT="$cendpoint")
    [[ -n "${COACH_REASONING_EFFORT:-}" ]] && cvars+=(COACH_REASONING_EFFORT="$COACH_REASONING_EFFORT")
    [[ -n "${COACH_TIMEOUT_MS:-}" ]] && cvars+=(COACH_TIMEOUT_MS="$COACH_TIMEOUT_MS")
    [[ -n "${COACH_MAX_OUTPUT_TOKENS:-}" ]] && cvars+=(COACH_MAX_OUTPUT_TOKENS="$COACH_MAX_OUTPUT_TOKENS")
  else
    cvars+=(COACH_MODE=scripted)
    echo "   No COACH_DEPLOYMENT (or AZURE_ENDPOINT): the Coach runs its scripted model (no Azure calls)."
  fi
  # 0..1 replicas: scale to zero when idle. The game server wakes it at each round start.
  az containerapp update -n "$COACH_APP" -g "$RG" -o none \
    --min-replicas 0 --max-replicas 1 --cpu 0.5 --memory 1.0Gi \
    --scale-rule-name http-wake --scale-rule-type http --scale-rule-http-concurrency 20 \
    --set-env-vars "${cvars[@]}" || return 1

  if [[ -n "${COACH_DEPLOYMENT:-}" && -n "$cresource" ]]; then
    echo "   Managed identity -> '$COACH_ROLE' on the model's resource"
    principal="$(az containerapp identity assign -n "$COACH_APP" -g "$RG" --system-assigned --query principalId -o tsv)" || return 1
    az role assignment create --assignee-object-id "$principal" --assignee-principal-type ServicePrincipal \
      --role "$COACH_ROLE" --scope "$cresource" -o none 2>/dev/null \
      || echo "   (role already assigned, or you lack rights to assign it: ask an Owner)"
  fi

  fqdn="$(az containerapp show -n "$COACH_APP" -g "$RG" --query properties.configuration.ingress.fqdn -o tsv)" || return 1
  echo "   Pointing the game at https://$fqdn"
  az containerapp secret set -n "$APP" -g "$RG" -o none --secrets coach-key="$key" || return 1
  az containerapp update -n "$APP" -g "$RG" -o none \
    --set-env-vars COACH_URL="https://$fqdn" COACH_KEY=secretref:coach-key || return 1
}
if [[ "$COACH_DEPLOY" == "1" && -f apps/coach/Dockerfile ]]; then
  deploy_coach || echo "!! Coach step failed. The game is deployed and shows the offline summary after each round."
else
  echo "==> Coach: skipped (COACH_DEPLOY=$COACH_DEPLOY)"
fi

FQDN="$(az containerapp show -n "$APP" -g "$RG" --query properties.configuration.ingress.fqdn -o tsv)"
# Wait for the NEW revision to be running and healthy. In single-revision mode Azure keeps serving the
# old revision while a new one crash-loops, so /health alone can pass on the old code.
LATEST="$(az containerapp show -n "$APP" -g "$RG" --query properties.latestRevisionName -o tsv)"
echo "==> Waiting for revision $LATEST to run (up to 5 min)"
rev_ok=0
for i in $(seq 1 30); do
  curl -fsS -m 10 -o /dev/null "https://$FQDN/health" 2>/dev/null || true  # wake it if scaled to zero
  read -r running health < <(az containerapp revision show -n "$APP" -g "$RG" --revision "$LATEST" \
    --query "[properties.runningState, properties.healthState]" -o tsv | tr '\n' ' '; echo)
  echo "   $LATEST: running=$running health=$health"
  if [[ "$running" =~ ^Running && "$health" == "Healthy" ]]; then rev_ok=1; break; fi
  [[ "$running" == "Failed" || "$running" == "Degraded" ]] && break
  sleep 10
done
if [[ $rev_ok != 1 ]]; then
  echo "!! New revision $LATEST is not healthy. Azure keeps serving the previous revision."
  echo "   Logs: az containerapp logs show -n $APP -g $RG --revision $LATEST --tail 50"
  exit 1
fi

echo "==> Health check"
# The first request after a scale-to-zero wakes the app; that can take ~10-30 s.
for i in 1 2 3 4 5 6 7 8 9; do curl -fsS -m 30 "https://$FQDN/health" && break; sleep 10; done
echo
echo "Phones:    https://$FQDN/"
if [[ -n "${ADMIN_KEY:-}" ]]; then
  echo "Projector: https://$FQDN/screen/#k=$ADMIN_KEY"
  echo "Save that projector link somewhere private. It is not stored anywhere else in plain text."
else
  echo "Projector: https://$FQDN/screen/#k=<your existing presenter key>"
  echo "Lost it? Run: infra/deploy.sh --rotate"
fi
