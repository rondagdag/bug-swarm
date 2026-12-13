#!/usr/bin/env bash
# The app scales to zero by itself when idle (see deploy.sh). Use this to pin it on for a talk.
#   infra/scale.sh on     # pin 1 replica: no cold start, no idle scale-down mid-talk (~10 min before the talk)
#   infra/scale.sh auto   # back to scale-to-zero when idle (right after the talk; `off` works too)
#   infra/scale.sh down   # delete EVERYTHING in the resource group (asks first)
set -euo pipefail
RG="${RG:-bug-swarm-rg}"; APP="${APP:-bug-swarm}"
case "${1:-}" in
  on)  az containerapp update -n "$APP" -g "$RG" --min-replicas 1 --max-replicas 1 -o none
       FQDN="$(az containerapp show -n "$APP" -g "$RG" --query properties.configuration.ingress.fqdn -o tsv)"
       for i in 1 2 3 4 5 6 7 8 9; do curl -fsS -m 30 "https://$FQDN/health" && break; sleep 10; done
       echo; echo "Pinned on: https://$FQDN/   Run 'infra/scale.sh auto' after the talk, or it keeps billing." ;;
  auto|off) az containerapp update -n "$APP" -g "$RG" --min-replicas 0 --max-replicas 1 -o none
       echo "Auto: scales to zero ~5 min after the last request." ;;
  down) read -r -p "Delete resource group '$RG' and everything in it? Type the name to confirm: " ans
        [[ "$ans" == "$RG" ]] && az group delete -n "$RG" --yes --no-wait && echo "Deleting $RG." || echo "Cancelled." ;;
  *) echo "Usage: $0 on|auto|down"; exit 2 ;;
esac
