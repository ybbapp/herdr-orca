# Invoked as sh -c with an absolute path. Exit 3 for system documents.
p=$1
case "$p" in "~/"*) p="$HOME/${p#??}";; esac
[ -f "$p" ] && [ -r "$p" ] || exit 1
printf '%s' "$p"
case "$(printf '%s' "${p##*.}" | tr '[:upper:]' '[:lower:]')" in
  mp4|mov|mkv|avi|webm|mp3|wav|flac|m4a|jpg|jpeg|png|gif|webp|heic|zip|7z|rar|docx|pptx|xlsx|pdf|svg|eps|rtf|stl|obj|step|stp|3mf|dxf|usda|dae|m3u8|pages|numbers|keynote) exit 3 ;;
esac
# Detect binary data even on minimal hosts without file(1).
if [ "$(LC_ALL=C file -Lb --mime-encoding "$p" 2>/dev/null)" = binary ]; then
  [ ! -s "$p" ] || exit 3
fi
if head -c 8192 "$p" | LC_ALL=C od -An -v -tu1 | grep -Eq '(^|[[:space:]])0([[:space:]]|$)'; then
  exit 3
fi
exit 0
