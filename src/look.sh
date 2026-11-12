#!/usr/bin/env bash
# Asks the running Wall-e app for a screenshot of Mark's screen and prints its path. Usage: look.sh <look folder>
# With a JSON step as the second argument it asks Wall-e to do that mouse or keyboard step instead and prints "done".
dir="$1"
[ -d "$dir" ] || { echo "Not done: Wall-e is not running." >&2; exit 1; }
rm -f "$dir/done"
tries=80 # 20 seconds for a screenshot
if [ -n "$2" ]; then
  printf '%s' "$2" > "$dir/request.tmp" && mv -f "$dir/request.tmp" "$dir/request"
  tries=1200 # 5 minutes: Mark answers in the chat first, and GNOME may ask him too
else
  touch "$dir/request"
fi
for _ in $(seq 1 "$tries"); do
  if [ -f "$dir/done" ]; then
    read -r status rest < "$dir/done"
    rm -f "$dir/done"
    [ "$status" = ok ] && { echo "$rest"; exit 0; }
    echo "Not done: $rest" >&2; exit 1
  fi
  sleep 0.25
done
rm -f "$dir/request"
echo "Not done: Wall-e did not answer in time." >&2
exit 1
