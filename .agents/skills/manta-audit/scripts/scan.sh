#!/usr/bin/env bash
# Read-only first pass of the manta-audit skill: prints candidates, never edits. A hit is a lead to read, not a verdict.
# Usage: .agents/skills/manta-audit/scripts/scan.sh [path ...]   (default: apps packages)
set -u
cd "$(git rev-parse --show-toplevel)"
targets=("$@"); [ ${#targets[@]} -eq 0 ] && targets=(apps packages)
g() { grep -rn --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=target --include='*.ts' --include='*.vue' "$@" "${targets[@]}"; }
section() { printf '\n== %s\n' "$1"; }
src() { grep -v '/test/'; }

section "imports without an extension (rule: .ts extensions in imports)"
g -E 'from "\.{1,2}/[^"]*"' | grep -vE '\.(ts|vue|css|json)"' | src
section "type escapes: any, @ts-ignore, @ts-expect-error (outside tests)"
g -E '\bas any\b|: any\b|<any>|@ts-ignore|@ts-expect-error' | src | grep -vE '^\S+:[0-9]+:\s*(//|\*)'
section "console.log/debug outside a CLI entry point"
g -E 'console\.(log|debug)' | src | grep -vE 'apps/mantad/src/(launch|main)\.ts'
section "process.env read outside the daemon entry points (configuration should arrive as an argument)"
g 'process\.env' | src | grep -vE 'apps/mantad/src/(launch|main|daemon)\.ts'
section "left-over work markers"
g -E 'TODO|FIXME|HACK|XXX'
section "disabled tests"
g -E '\.(skip|only)\(|\bxit\(|\bxdescribe\('
section "files over 600 lines (read them: is it one concern?)"
find "${targets[@]}" \( -name '*.ts' -o -name '*.vue' \) -not -path '*/node_modules/*' -not -path '*/dist/*' -not -path '*/test/*' -print0 | xargs -0 wc -l | awk '$1>600 && $2!="total"'
section "ported files (header 'Ported'/'Adapted') missing from THIRD_PARTY.md"
for f in $(grep -rlE '^// (Ported|Adapted)' "${targets[@]}" --include='*.ts' --exclude-dir=node_modules 2>/dev/null | grep -v '/test/'); do
  grep -q "$(dirname "$f" | sed 's#/src$##')" THIRD_PARTY.md || echo "$f"
done
printf '\n(done: %s)\n' "${targets[*]}"
