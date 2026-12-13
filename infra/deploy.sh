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
set -euo pipefail

RG="${RG:-bug-swarm-rg}"
APP="${APP:-bug-swarm}"
ENV_NAME="${ENV_NAME:-bug-swarm-env}"
LOCATION="${LOCATION:-eastus2}"
DECISION_ROLE="${DECISION_ROLE:-Cognitive Services User}"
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

FQDN="$(az containerapp show -n "$APP" -g "$RG" --query properties.configuration.ingress.fqdn -o tsv)"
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
