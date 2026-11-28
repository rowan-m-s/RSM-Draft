#!/usr/bin/env bash
# Commit and push public/data if anything changed. Exit 0 on no change or a
# successful push, 1 if three push attempts failed (the commit stays local and
# goes out with the next successful push).
#
# A scheduled run can race a push; rebase and retry rather than fail. A failed
# rebase leaves the tree mid-conflict, so each retry aborts any stuck rebase
# first — otherwise a genuine conflict fails identically on every attempt with
# "unmerged files" rather than actually retrying the pull.
set -u

if [ -n "$(git status --porcelain public/data)" ]; then
  git add public/data
  git commit -q -m "Update league data"
elif [ -z "$(git log --oneline "origin/${GITHUB_REF_NAME:-main}..HEAD" 2>/dev/null)" ]; then
  echo "No change."
  exit 0
fi

for attempt in 1 2 3; do
  git rebase --abort 2>/dev/null || true
  if git pull -q --rebase --autostash origin "${GITHUB_REF_NAME:-main}" && git push -q; then
    echo "Pushed $(git rev-parse --short HEAD)."
    exit 0
  fi
  echo "Push attempt $attempt failed, retrying..."
  sleep 5
done
echo "Could not push after 3 attempts."
exit 1
