#!/usr/bin/env bash
set -euo pipefail
repo_root="$(git rev-parse --show-toplevel)"
chmod +x \
  "$repo_root/.githooks/pre-commit" \
  "$repo_root/.githooks/commit-msg" \
  "$repo_root/.githooks/prepare-commit-msg"
git -C "$repo_root" config extensions.worktreeConfig true
git -C "$repo_root" config --worktree core.hooksPath .githooks
printf 'Installed EasyBangumi commit review hooks (worktree core.hooksPath=.githooks).\n'
