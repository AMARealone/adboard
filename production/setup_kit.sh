#!/usr/bin/env bash
# Kit de montage du chat de production : à lancer une fois au début d'un passage qui produit des vidéos ou des finitions d'images.
# Idempotent (ne refait rien de ce qui est déjà là). Durée : 3 à 8 minutes la première fois.
set -u
SK=~/.claude/skills; KIT=~/videokit; mkdir -p "$SK" "$KIT"
log() { echo "[kit] $*"; }

# 1. Outils
command -v ffmpeg >/dev/null || { log "ffmpeg absent : apt-get install -y ffmpeg"; apt-get install -y -qq ffmpeg >/dev/null 2>&1; }
pip install --break-system-packages -q -U yt-dlp >/dev/null 2>&1 && log "yt-dlp ok"
if [ ! -x /opt/videokit/bin/whisperx ]; then
  python3 -m venv /opt/videokit && /opt/videokit/bin/pip install -q --no-cache-dir -U pip \
  && /opt/videokit/bin/pip install -q --no-cache-dir whisperx >/dev/null 2>&1 && log "whisperX ok" || log "whisperX : installation impossible"
fi
ln -sf /opt/videokit/bin/whisperx /usr/local/bin/whisperx 2>/dev/null

# 2. Compétences de montage (dépôts GitHub publics)
clone() { local r=$1 d="$KIT/$(echo "$1" | tr / _)"; [ -d "$d" ] || git clone -q --depth 1 "https://github.com/$r.git" "$d" 2>/dev/null; echo "$d"; }
inst() { local src=$1 n; n=$(grep -m1 '^name:' "$src/SKILL.md" 2>/dev/null | sed 's/name:\s*//;s/["'"'"']//g' | tr -d ' '); [ -z "$n" ] && n=$(basename "$src"); [ -e "$SK/$n" ] || cp -r "$src" "$SK/$n"; }
D=$(clone kajisho5/ffmpeg-skill); [ -e "$SK/ffmpeg-skill" ] || { mkdir -p "$SK/ffmpeg-skill"; tar -C "$D" --exclude .git --exclude .claude --exclude .github --exclude ./skills --exclude fuzz --exclude evals --exclude benchmarks -cf - . | tar -C "$SK/ffmpeg-skill" -xf -; }
for g in heygen-com/hyperframes remotion-dev/skills iart-ai/motion-skills cloudai-x/threejs-skills; do D=$(clone $g); for s in "$D"/skills/*/; do [ -f "$s/SKILL.md" ] && inst "${s%/}"; done; done
log "compétences installées : $(ls "$SK" | grep -v synced | wc -l)"

# 3. Chrome local pour les rendus HTML (Remotion, HyperFrames, lower-thirds)
CH=$(ls -d /opt/pw-browsers/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell 2>/dev/null | head -1)
[ -z "$CH" ] && { npx -y playwright install chromium-headless-shell >/dev/null 2>&1; CH=$(ls -d ~/.cache/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell 2>/dev/null | head -1); }
echo "export REMOTION_BROWSER_EXECUTABLE=$CH" > ~/.videokit_env; echo "export PLAYWRIGHT_BROWSERS_PATH=$(dirname "$(dirname "$(dirname "$CH")")")" >> ~/.videokit_env
log "Chrome local : ${CH:-introuvable}. Avant un rendu : source ~/.videokit_env"
