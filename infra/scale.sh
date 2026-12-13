#!/usr/bin/env bash
# Turn the cloud game on before an event and off after it, to save money between talks.
#   infra/scale.sh on    # 1 replica, always running (do this ~10 minutes before the talk)
#   infra/scale.sh off   # 0 replicas: nothing runs, rooms are gone, the URL wakes it slowly on first visit
#   infra/scale.sh down  # delete EVERYTHING in the resource group (asks first)
set -euo pipefail
RG="${RG:-bug-swarm-rg}"; APP="${APP:-bug-swarm}"
case "${1:-}" in
  on)  az containerapp update -n "$APP" -g "$RG" --min-replicas 1 --max-replicas 1 -o none
       FQDN="$(az containerapp show -n "$APP" -g "$RG" --query properties.configuration.ingress.fqdn -o tsv)"
       for i in 1 2 3 4 5 6; do curl -fsS "https://$FQDN/health" && break; sleep 10; done; echo; echo "On: https://$FQDN/" ;;
  off) az containerapp update -n "$APP" -g "$RG" --min-replicas 0 --max-replicas 1 -o none; echo "Off (scales to zero when idle)." ;;
  down) read -r -p "Delete resource group '$RG' and everything in it? Type the name to confirm: " ans
        [[ "$ans" == "$RG" ]] && az group delete -n "$RG" --yes --no-wait && echo "Deleting $RG." || echo "Cancelled." ;;
  *) echo "Usage: $0 on|off|down"; exit 2 ;;
esac
