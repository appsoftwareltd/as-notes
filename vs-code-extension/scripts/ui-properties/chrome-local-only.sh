#!/bin/sh
# Bombadil's browser, kept on this machine: every host but localhost resolves to nothing, so a
# random UI run sends no page views to the production analytics and loads no YouTube embeds.
# CHROME_REAL is the Chromium to run (scripts/ui-properties.mjs sets it).
exec "$CHROME_REAL" --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1" "$@"
