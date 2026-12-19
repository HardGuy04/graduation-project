#!/usr/bin/env bash
set -euo pipefail

cd /home/deploy/app

TAG="${1:-}"
if [ -z "$TAG" ]; then
  echo "Usage: $0 <image-tag>"
  exit 1
fi

# Lưu tag đang dùng để rollback. Ảnh cũ vẫn còn trên máy nên có thể gắn lại.
ROLLBACK_TAG="rollback-$(date +%Y%m%d-%H%M%S)"
for pair in "app:backend" "frontend:frontend" "recommend:recommend" "chatbot:chatbot"; do
  svc="${pair%%:*}"
  repo="${pair##*:}"
  current=$(docker compose images -q "$svc" | head -n 1 || true)
  if [ -n "$current" ]; then
    docker tag "$current" "ghcr.io/hardguy04/graduation-project/$repo:$ROLLBACK_TAG"
  fi
done
printf '%s' "$ROLLBACK_TAG" > .previous_tag

echo "Deploying $TAG (rollback tag: $ROLLBACK_TAG)"

restore() {
  echo "Rolling back to $ROLLBACK_TAG"
  IMAGE_TAG="$ROLLBACK_TAG" docker compose up -d --remove-orphans || true
  printf '%s' "$ROLLBACK_TAG" > .current_tag
}

if ! IMAGE_TAG="$TAG" docker compose pull app frontend recommend chatbot; then
  restore
  exit 1
fi

if ! IMAGE_TAG="$TAG" docker compose up -d --remove-orphans; then
  restore
  exit 1
fi

ok=0
for i in $(seq 1 20); do
  if docker compose exec -T app node -e "require('http').get('http://127.0.0.1:5000/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))" >/dev/null 2>&1; then
    ok=1
    break
  fi
  echo "Waiting for health ($i/20)..."
  sleep 3
done

if [ "$ok" -ne 1 ]; then
  echo "Health check failed"
  restore
  exit 1
fi

printf '%s' "$TAG" > .current_tag
docker image prune -f
echo "Deploy $TAG OK"
