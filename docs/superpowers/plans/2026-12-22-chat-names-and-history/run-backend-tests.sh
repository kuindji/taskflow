#!/usr/bin/env bash
# The backend suite in independent parallel parts, plus the typecheck: about a minute
# instead of three. Run it from the repo root. The full output is in the printed folder.
T=$(mktemp -d); echo "$T"; P=packages/backend/tests; S=packages/backend/src
t(){ n=$1; shift; s=$(date +%s); bun test "$@" > $T/$n.txt 2>&1; echo "$n $(( $(date +%s)-s ))s $(grep -E '^ *[0-9]+ (pass|fail)' $T/$n.txt | tr '\n' ' ')"; grep "(fail)" $T/$n.txt; }
t tests-other $P/api $P/config $P/handlers $P/utils $P/ws $P/index.test.ts &
t tests-a-o $P/services/[a-o]*.test.ts $P/services/cdp &
t tests-p-r $P/services/[p-r]*.test.ts $P/services/sim &
t tests-s-z $P/services/[s-z]*.test.ts $P/services/theme-parsers &
t src $S/services $S/api $S/handlers $S/ws $S/utils packages/shared &
(bun run typecheck > $T/tc.txt 2>&1; echo "typecheck exit $?") &
wait
