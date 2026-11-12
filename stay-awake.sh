#!/bin/bash
# Blocks idle sleep, suspend and lid-close sleep until the battery drops to 20% (or lower).
# Ends by itself at the limit, or when stopped with: pkill -f stay-awake-hold
LIMIT=${1:-20}
exec systemd-inhibit --what=sleep:idle:handle-lid-switch:handle-suspend-key --who="Wall-e" --why="Stay awake until battery is ${LIMIT}%" --mode=block \
  bash -c 'exec -a stay-awake-hold bash -c "while true; do c=\$(cat /sys/class/power_supply/BAT*/capacity | head -1); [ \"\$c\" -le '"$LIMIT"' ] && exit 0; sleep 30; done"'
