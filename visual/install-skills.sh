#!/bin/sh
# Optional, project-local reference material. Never auto-load third-party prompts.
set -eu
cd "$(dirname "$0")/.."
installer="${CODEX_HOME:-$HOME/.codex}/skills/.system/skill-installer/scripts/install-skill-from-github.py"
test -f "$installer" || { echo "Codex skill-installer is required." >&2; exit 1; }
dest=node_modules/.cache/design-skills
install_reference() {
  repo=$1 rev=$2
  shift 2
  for path in "$@"; do
    target="$dest/$rev/${path##*/}"
    if ! test -s "$target/SKILL.md"; then
      python3 "$installer" --repo "$repo" --ref "$rev" --path "$path" --dest "$dest/$rev"
    fi
    test -s "$target/SKILL.md"
    printf '%s\n' "$target/SKILL.md"
  done
}
install_reference pbakaus/impeccable d5d8b7526ed8818e8715ae446ed60dc3d949c900 .agents/skills/impeccable
install_reference vercel-labs/agent-skills 18e8440f8e9eebe072fe1617bf19af957e942a97 skills/web-design-guidelines
install_reference jakubkrehel/make-interfaces-feel-better 10f53d8368fdb7c28c3116ce33dc337d29a3e034 skills/make-interfaces-feel-better
install_reference emilkowalski/skills 8191efe18fc813cc77854c0b7dc10960d18130fa skills/break-ui skills/fix-layout-shift skills/mobile-native skills/review-animations skills/emil-design-eng
install_reference ibelick/skills 9cbc21ecaadc099e4ba6478b051b615cbe9d066a skills/extract-taste
install_reference Leonxlnx/taste-skill 952435f63acece7d2fcb4b4d3c1786c1c43603e0 skills/taste-skill
