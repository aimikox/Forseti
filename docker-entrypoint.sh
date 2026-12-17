#!/bin/sh
# Starts as root, hands the data folder to the bot user and then switches to it for good.
# Needed because host folders (e.g. "./data:/data"), old volumes or "docker compose cp"
# create files owned by root.
DATA="${DATA_DIR:-/data}"

if [ "$(id -u)" != "0" ]; then
  # Already started as a normal user (e.g. "user:" in the compose file)
  exec "$@"
fi

RUN_UID="$(id -u node)"
RUN_GID="$(id -g node)"

mkdir -p "$DATA"
# Only touch files that don't already belong to the bot; -h doesn't follow symlinks
if ! find "$DATA" \( ! -user "$RUN_UID" -o ! -group "$RUN_GID" \) -exec chown -h "$RUN_UID:$RUN_GID" {} + ; then
  echo "WARNUNG: Besitzer von $DATA konnte nicht angepasst werden." >&2
  echo "         Fehlen 'cap_add' (CHOWN, DAC_OVERRIDE) in der docker-compose.yml, oder blockiert SELinux den Ordner?" >&2
  echo "         Manuell auf dem Host: sudo chown -R $RUN_UID:$RUN_GID <Datenordner>" >&2
fi

if ! setpriv --reuid="$RUN_UID" --regid="$RUN_GID" --clear-groups true 2>/dev/null; then
  echo "FEHLER: Der Container darf nicht zum Bot-Nutzer wechseln." >&2
  echo "        Bitte die Zeilen unter 'cap_add' (SETUID, SETGID) aus der aktuellen docker-compose.yml übernehmen." >&2
  exit 1
fi

exec setpriv --reuid="$RUN_UID" --regid="$RUN_GID" --clear-groups -- "$@"
