#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p "$HOME/.local/bin" "$HOME/.agents/skills/herdr-open" "$HOME/.claude/skills"
install -m 755 herdr-open "$HOME/.local/bin/herdr-open"
install -m 644 SKILL.md "$HOME/.agents/skills/herdr-open/SKILL.md"
if [ ! -e "$HOME/.claude/skills/herdr-open" ]; then
  ln -s "$HOME/.agents/skills/herdr-open" "$HOME/.claude/skills/herdr-open"
fi
