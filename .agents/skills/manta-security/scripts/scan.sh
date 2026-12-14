#!/usr/bin/env bash
# Read-only first pass of the manta-security skill: prints leads, never edits. A hit is something to read, not a verdict.
# Usage: .agents/skills/manta-security/scripts/scan.sh [path ...]   (default: apps packages)
set -u
cd "$(git rev-parse --show-toplevel)"
targets=("$@"); [ ${#targets[@]} -eq 0 ] && targets=(apps packages)
g() { grep -rnE --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=target --include='*.ts' --include='*.vue' "$@" "${targets[@]}"; }
section() { printf '\n== %s\n' "$1"; }
src() { grep -v '/test/'; }

section "secret-shaped strings anywhere in the tree (same shapes as packages/contracts/src/redact.ts)"
grep -rnIE --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=dist --exclude-dir=target \
  'sk-ant-[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----' . | grep -v 'redact\.ts\|redact\.test\.ts' | cut -c1-140
section "a whole environment handed on (…process.env): is each variable meant to reach the child?"
g '\.\.\.process\.env|env: process\.env' | src
section "a shell or string command (injection if any part comes from a client, an agent or a repository)"
g 'import \{[^}]*\bexec(Sync)?\b[^}]*\} from "(node:)?child_process"|shell: true|new Function\(|\beval\(' | src
section "servers or sockets that listen on more than loopback (rule 6)"
g 'listen\(|0\.0\.0\.0|"::"' | src | grep -vE '^\S+:[0-9]+:\s*(//|\*)'
section "TLS checks turned off, or wildcard CORS"
g 'rejectUnauthorized: *false|NODE_TLS_REJECT_UNAUTHORIZED|Access-Control-Allow-Origin|origin: *["'"'"']\*'
section "Math.random near anything like a token, id or code (use crypto)"
g 'Math\.random' | src
section "HTML built from text (XSS): v-html, innerHTML, insertAdjacentHTML"
g 'v-html|innerHTML|insertAdjacentHTML|outerHTML'
section "a token or secret placed in a URL or a log line"
g '[?&]token=|console\.(log|error|warn)\(.*(token|secret|password|authorization|env\b)' | src
section "files written without an explicit mode (should a private file be 0600?)"
g 'writeFileSync\(|writeFile\(|appendFileSync\(' | src | grep -v 'mode' | cut -c1-150
section "event payloads with free text: is each such field passed through redact()? (read the matches)"
grep -rnE --exclude-dir=node_modules --include='*.ts' 'store\.append\(\[' apps packages | grep -v '/test/' | grep -E 'prompt|message|summary|note|reason|error|output|text|stderr' | cut -c1-170
printf '\n(done: %s)\n' "${targets[*]}"
