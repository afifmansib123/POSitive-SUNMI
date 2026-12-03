#!/bin/zsh
# Drive the till on a device from the computer: find a view by its testID and act on it.
# Used by every device check since chapter 16; kept here since chapter 22 (it used to live in /tmp
# and went with every restart of the Mac).
#   ui.sh tap <id>          tap the middle of the view
#   ui.sh text <id>         the text of the view
#   ui.sh texts             every text on the screen
#   ui.sh ids               every testID on the screen
#   ui.sh pin <prefix> 1234 tap <prefix>-key-1, -2, -3, -4 (a keypad)
#   ui.sh type <id> "text"  tap a text field and type into it (spaces allowed)
#   ui.sh back              the back key: closes the keyboard when it is up
#   ui.sh shot <name>       a screenshot to $SHOTS/<name>.png (default: tmp-shots/ in the repository; never commit it)
#   ui.sh link <step>       run a development step: posdev://run/<step>
#   ui.sh fix               put the USB forwarding back (it drops by itself)
# A list draws only the rows on screen: an id below the fold is "NOT FOUND".
S=${DEV:-$(adb devices | awk 'NR>1 && $2=="device" {print $1; exit}')}
SHOTS=${SHOTS:-$(cd "$(dirname "$0")/../../.." && pwd)/tmp-shots}
dump() { adb -s $S shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb -s $S shell cat /sdcard/ui.xml | perl -pe 's/>/>\n/g'; }
case "$1" in
  shot) mkdir -p "$SHOTS"; adb -s $S exec-out screencap -p > "$SHOTS/$2.png" ;;
  ids)  dump | grep -oE 'resource-id="[^"]+"' | sort -u | tr '\n' ' ' ;;
  text) dump | grep -E "resource-id=\"$2\"" | grep -oE ' text="[^"]*"' | head -1 | sed 's/^ text="//; s/"$//' ;;
  texts) dump | grep -oE ' text="[^"]+"' | sed 's/^ text="//; s/"$//' | tr '\n' '|' ;;
  tap)
    b=$(dump | grep -E "resource-id=\"$2\"" | head -1 | grep -oE 'bounds="\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]"' | grep -oE '[0-9]+' | tr '\n' ' ')
    [ -z "$b" ] && { echo "NOT FOUND: $2"; exit 1; }
    set -- $(echo $b); adb -s $S shell input tap $(( ($1+$3)/2 )) $(( ($2+$4)/2 )) ;;
  pin) for d in $(echo $3 | grep -o .); do [ "$d" = "." ] && d=dot; $0 tap $2-key-$d; done ;;
  type) $0 tap $2 || exit 1; sleep 1; adb -s $S shell input text "$(echo "$3" | sed 's/ /%s/g')"; sleep 1 ;;
  back) adb -s $S shell input keyevent 4; sleep 1 ;;
  link) adb -s $S shell am start -a android.intent.action.VIEW -d "posdev://run/$2" >/dev/null 2>&1; sleep 1.5 ;;
  fix) adb -s $S reverse tcp:8081 tcp:8081 >/dev/null; adb -s $S reverse tcp:3000 tcp:3000 >/dev/null; adb -s $S reverse tcp:9001 tcp:9001 >/dev/null ;;  # Metro, the backend, the broker (chapter 41)
  *) sed -n 2,14p "$0" ;;
esac
