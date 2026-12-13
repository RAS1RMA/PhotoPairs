#!/bin/bash
# Startet PhotoPairs auf diesem Mac. Fenster offen lassen, solange gespielt wird.
cd "$(dirname "$0")" || exit 1
(sleep 1; open "http://localhost:8791/") &
exec python3 -m http.server 8791 --bind 127.0.0.1
