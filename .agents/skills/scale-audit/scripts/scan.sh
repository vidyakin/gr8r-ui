#!/usr/bin/env bash
# Быстрый статический скан кандидатов на скрытые scale/timeout/UI-loader ловушки.
# Использование:
#   bash .agents/skills/scale-audit/scripts/scan.sh --diff
#   bash .agents/skills/scale-audit/scripts/scan.sh packages/db/src/pricing.ts apps/web/src/app/pricing
set -euo pipefail

TARGETS=()
if [[ "${1:-}" == "--diff" || $# -eq 0 ]]; then
  while IFS= read -r f; do
    [[ -f "$f" ]] && TARGETS+=("$f")
  done < <(
    {
      git diff --name-only HEAD -- packages/db/src apps/api/src apps/web/src 2>/dev/null || true
      git ls-files --others --exclude-standard -- packages/db/src apps/api/src apps/web/src 2>/dev/null || true
    } | sort -u
  )
  if [[ ${#TARGETS[@]} -eq 0 ]]; then
    echo "No modified files in packages/db/src, apps/api/src, apps/web/src."
    exit 0
  fi
else
  TARGETS=("$@")
fi

DB_FILES=()
WEB_FILES=()
for t in "${TARGETS[@]}"; do
  if [[ -d "$t" ]]; then
    [[ "$t" == *apps/web* ]] && WEB_FILES+=("$t") || DB_FILES+=("$t")
  elif [[ "$t" == *.ts || "$t" == *.tsx ]]; then
    [[ "$t" == apps/web/* ]] && WEB_FILES+=("$t") || DB_FILES+=("$t")
  fi
done

section() {
  printf '\n=== %s ===\n' "$1"
}

if [[ ${#DB_FILES[@]} -gt 0 ]]; then
  section "1. inArray() calls (check chunking for >65535 Postgres param limit)"
  rg -n "inArray\(" "${DB_FILES[@]}" || echo "(none)"

  section "2. Batch .values() inserts (check chunking & .returning() overhead)"
  rg -n "\.values\(" "${DB_FILES[@]}" | head -n 60 || echo "(none)"

  section "3. .returning() calls (check if full row/JSONB is actually needed)"
  rg -n "\.returning\(\)" "${DB_FILES[@]}" | head -n 60 || echo "(none)"

  section "4. Potential N+1 loops (for/while with await db. or sql inside nearby lines)"
  rg -n -U "for\s*\([^)]*\)\s*\{[^}]{0,350}await\s+(db\.|tx\.|recordEvent\()" "${DB_FILES[@]}" | head -n 60 || echo "(none)"

  section "5. Bulk recordEvents / heavy event payloads"
  rg -n "recordEvents\(" "${DB_FILES[@]}" || echo "(none)"
fi

if [[ ${#WEB_FILES[@]} -gt 0 ]]; then
  section "6. Frontend file upload / fetch / import calls (check Loader2 & batching)"
  rg -n "importPreview|importDocument|createProducts|matchByName|new File\(|fetch\(" "${WEB_FILES[@]}" | head -n 60 || echo "(none)"
fi
