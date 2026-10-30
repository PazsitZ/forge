#!/usr/bin/env bash
# install.sh — install the nightly forge systemd user units.
#
# User units (not system) because the claude CLI reads its credentials from
# ~/.claude and lives in ~/.local/bin; a system unit would have to reconstruct
# both. The cost of that choice is lingering: without it, user units stop when
# you log out, so the 02:00 timer would never fire on a headless Pi.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UNIT_DIR="$HOME/.config/systemd/user"

mkdir -p "$UNIT_DIR"
install -m 644 "$SCRIPT_DIR/raz-nightly.service" "$UNIT_DIR/"
install -m 644 "$SCRIPT_DIR/raz-nightly.timer"   "$UNIT_DIR/"

systemctl --user daemon-reload
systemctl --user enable --now raz-nightly.timer

echo "installed:"
systemctl --user list-timers raz-nightly.timer --no-pager || true

if [[ "$(loginctl show-user "$USER" --property=Linger --value 2>/dev/null)" != "yes" ]]; then
    cat <<EOF

WARNING: lingering is disabled for $USER, so this timer will NOT fire while you
are logged out — which is every night. Enable it once, as root:

    sudo loginctl enable-linger $USER

EOF
fi

cat <<EOF
Run it by hand with:
    systemctl --user start raz-nightly.service
    journalctl --user -u raz-nightly -f
EOF
