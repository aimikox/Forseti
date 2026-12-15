#!/bin/sh
# Startet als root, gibt den Datenordner dem Bot-Nutzer und wechselt dann dauerhaft zu ihm.
# Nötig, weil Host-Ordner (z. B. "./data:/data"), alte Volumes oder "docker compose cp"
# Dateien anlegen, die root gehören.
DATA="${DATA_DIR:-/data}"

if [ "$(id -u)" != "0" ]; then
  # Bereits als normaler Nutzer gestartet (z. B. "user:" in der Compose-Datei)
  exec "$@"
fi

RUN_UID="$(id -u node)"
RUN_GID="$(id -g node)"

mkdir -p "$DATA"
# Nur Dateien anfassen, die nicht schon dem Bot gehören; -h folgt keinen Symlinks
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
