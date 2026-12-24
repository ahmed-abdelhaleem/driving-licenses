#!/bin/sh
# Print lessons without front matter clutter and Swedish quotes, for review.
cd "$(dirname "$0")/../../content/lessons" || exit 1
for l in "$@"; do f=$(ls */"$l".md); echo "=================== $f"; grep -v '^> \|^>$\|^sources:\|^paths:\|^id:\|^module:\|^$\|^:::$\|^updated:' "$f" | sed 's/\[\[term:[^]|]*|\([^]]*\)\]\]/\1/g; s/\[\[sign:[^]|]*|\([^]]*\)\]\]/\1/g; s/\[\[src:\([^]]*\)\]\]/{\1}/g'; done
