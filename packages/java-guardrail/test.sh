#!/bin/bash
# End-to-end tests in scratch git repos. GUARDRAIL_CMD overrides the command (default: jbang on the script).
set -u
here=$(cd "$(dirname "$0")" && pwd)
GR=${GUARDRAIL_CMD:-"jbang $here/OnecxGuardrail.java"}
fix=$here/fixtures
fail=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1 (expected $3, got $2)"; fail=1; fi; }
newrepo() {
  d=$(mktemp -d); cd "$d" || exit 2
  git init -q . && git config user.email t@t && git config user.name t
  git commit -q --allow-empty -m init
}
put() { mkdir -p "$(dirname "$2")"; cp "$fix/$1.java.fixture" "$2"; }
run() { $GR "$@" >/tmp/gr-out.txt 2>/tmp/gr-err.txt; echo $?; }

echo "# staged new bad file"
newrepo; put Bad src/Bad.java; git add .
check "exit 1" "$(run --staged)" 1
grep -q "TOO_MANY_PARAMETERS" /tmp/gr-err.txt && grep -q "BOOLEAN_FLAG_PARAMETER" /tmp/gr-err.txt \
  && grep -q "Target: src/Bad.java :: Bad.many" /tmp/gr-err.txt && grep -q "Metric: new -> 4 (allowed: <= 3)" /tmp/gr-err.txt \
  && echo "ok   agent output" || { echo "FAIL agent output"; fail=1; }
put Good src/Good.java; git rm -q --cached src/Bad.java; rm src/Bad.java; git add .
check "good file passes" "$(run --staged)" 0
grep -q "PASSED\] 1 file" /tmp/gr-out.txt && echo "ok   pass line" || { echo "FAIL pass line"; fail=1; }

echo "# ratchet"
newrepo; put Legacy src/Legacy.java; git add .; git commit -q -m legacy
put Legacy5 src/Legacy.java; git add .
check "increase fails" "$(run --staged)" 1
put Legacy src/Legacy.java; git add .
check "unchanged passes" "$(run --staged)" 0
put Legacy3 src/Legacy.java; git add .
check "decrease passes" "$(run --staged)" 0

echo "# root in a subdirectory"
newrepo; put Legacy sub/src/Legacy.java; git add .; git commit -q -m legacy
echo "// note" >> sub/src/Legacy.java; git add .
check "legacy file below --root passes" "$(run --root sub)" 0
check "staged legacy file below --root passes" "$(run --root sub --staged)" 0
grep -q "PASSED\] 1 file" /tmp/gr-out.txt && echo "ok   staged file below --root is checked" || { echo "FAIL staged file below --root is checked"; fail=1; }
put Legacy5 sub/src/Legacy.java; git add .
check "staged increase below --root fails" "$(run --root sub --staged)" 1
put Legacy sub/src/Legacy.java; put Supp sub/src/Supp.java; git add .; git commit -q -m suppression
echo "// note" >> sub/src/Supp.java; git add .
check "existing suppression below --root passes" "$(run --root sub)" 0

echo "# only changes against HEAD are analysed"
newrepo; put Legacy src/Legacy.java; put CycA src/a/CycA.java; put CycB src/b/CycB.java; git add .; git commit -q -m legacy
check "clean tree passes" "$(run)" 0
grep -q "PASSED\] 3 file" /tmp/gr-out.txt && echo "ok   clean tree counts all files" || { echo "FAIL clean tree counts all files"; fail=1; }
check "clean tree fails with --strict" "$(run --strict)" 1
put Good "src/Good one.java"
check "legacy debt and cycle pass next to a new file" "$(run)" 0
put Bad src/Bad.java
check "untracked bad file fails" "$(run)" 1
rm src/Bad.java; put Supp src/Legacy.java; git add .; git show HEAD:src/Legacy.java > src/Legacy.java
check "staged change fails when the working tree is back to HEAD" "$(run --staged)" 1
newrepo; put Legacy src/Legacy.java; git add .; git commit -q -m legacy; git mv src/Legacy.java src/Moved.java
check "renamed file counts as new" "$(run)" 1
newrepo; put Good sub/src/Good.java; git add .; git commit -q -m good; put Bad src/Bad.java
check "changes outside --root do not count" "$(run --root sub)" 0
newrepo; for i in 1 2 3 4 5 6 7 8; do echo "class {" > "Broken$i.java"; done
check "files that cannot be parsed are skipped" "$(run)" 0
[ "$(grep -o 'skipped Broken[0-9]' /tmp/gr-err.txt | tr -dc 0-9)" = 12345678 ] && echo "ok   skipped files in order" || { echo "FAIL skipped files in order"; fail=1; }

echo "# baseline"
newrepo; put Bad src/Bad.java; git add .
check "fails without baseline" "$(run --strict)" 1
check "init-baseline exit" "$(run --init-baseline)" 0
grep -q '"runtime": "java"' .guardrail-baseline.json && echo "ok   baseline runtime" || { echo "FAIL baseline runtime"; fail=1; }
check "passes with baseline" "$(run)" 0
git add .; git commit -q -m legacy
check "unchanged file passes with baseline" "$(run)" 0
put Supp src/Supp.java
check "new suppression fails with baseline" "$(run)" 1

echo "# cycles"
newrepo; put CycA src/a/CycA.java; put CycB src/b/CycB.java; git add .
check "cycle fails" "$(run)" 1
grep -q "CIRCULAR_DEPENDENCY" /tmp/gr-err.txt && grep -q "demo.a -> demo.b -> demo.a" /tmp/gr-err.txt \
  && echo "ok   cycle output" || { echo "FAIL cycle output"; fail=1; }

newrepo; put CycA src/a/CycA.java; put CycB src/b/CycB.java; git add .; git commit -q -m legacy
put PkgZ src/p/PkgZ.java; put SubX src/p/sub/SubX.java; put SubY src/p/sub/SubY.java; put PkgHelper src/p/PkgHelper.java
check "new cycle next to an old one fails" "$(run)" 1
grep -q "demo.p -> demo.p.sub" /tmp/gr-err.txt && ! grep -q "demo.a" /tmp/gr-err.txt \
  && echo "ok   only the new cycle is reported" || { echo "FAIL only the new cycle is reported"; fail=1; }

echo "# suppressions"
newrepo; put Supp src/Supp.java; git add .
check "suppression fails" "$(run --staged)" 1
grep -q "FORBIDDEN_SUPPRESSION" /tmp/gr-err.txt && grep -q "src/Supp.java:4" /tmp/gr-err.txt \
  && echo "ok   suppression output" || { echo "FAIL suppression output"; fail=1; }

echo "# interfaces, records, enums, annotation types"
newrepo; put Shapes src/Shapes.java; git add .
check "shapes pass" "$(run --strict)" 0

echo "# test helpers under src/test"
pkgs() { put PkgZ src/main/java/demo/p/PkgZ.java; put SubX src/main/java/demo/p/sub/SubX.java; put SubY src/main/java/demo/p/sub/SubY.java; }
newrepo; pkgs; put PkgHelper src/test/java/demo/p/PkgHelper.java; git add .
check "test helper closes no cycle" "$(run --strict)" 0
newrepo; pkgs; put PkgHelper src/main/java/demo/p/PkgHelper.java; git add .
check "production cycle fails" "$(run --strict)" 1
grep -q "demo.p -> demo.p.sub -> demo.p" /tmp/gr-err.txt && echo "ok   production cycle output" || { echo "FAIL production cycle output"; fail=1; }
newrepo; put CycA src/test/java/demo/cycles/a/CycA.java; put CycB src/test/java/demo/cycles/b/CycB.java; git add .
check "cycle fixture under src/test passes" "$(run --strict)" 0
check "init-baseline with cycle fixture" "$(run --init-baseline)" 0
grep -q '"cycles": \[\]' .guardrail-baseline.json && echo "ok   baseline has no test cycles" || { echo "FAIL baseline has no test cycles"; fail=1; }
newrepo; put Builders src/test/java/demo/x/Builders.java; put Builders module-a/src/test/java/demo/x/Builders.java
touch module-a/pom.xml; git add .
check "long test helper method passes" "$(run --strict)" 0
check "long test helper method passes staged" "$(run --staged)" 0
echo '{ "version": 1, "testFilePatterns": ["*Test.java"] }' > .guardrailrc.json
check "explicit testFilePatterns replaces the defaults" "$(run --strict)" 1
newrepo; put Builders src/main/java/demo/test/Builders.java; git add .
check "long production method fails" "$(run --strict)" 1
grep -q "FUNCTION_TOO_LONG" /tmp/gr-err.txt && echo "ok   long production method output" || { echo "FAIL long production method output"; fail=1; }

echo "# fan-out of tests"
newrepo; put Wide src/test/java/demo/Wide.java; git add .
check "fan-out of 20 passes in a test" "$(run --strict)" 0
echo '{ "version": 1, "thresholds": { "maxTestFanOut": 19 } }' > .guardrailrc.json
check "maxTestFanOut overrides the test limit" "$(run --strict)" 1
grep -q "FAN_OUT_TOO_HIGH" /tmp/gr-err.txt && grep -q "allowed: <= 19" /tmp/gr-err.txt \
  && echo "ok   test fan-out output" || { echo "FAIL test fan-out output"; fail=1; }
newrepo; put Wide src/main/java/demo/Wide.java; git add .
check "fan-out of 20 fails in production code" "$(run --strict)" 1
grep -q "FAN_OUT_TOO_HIGH" /tmp/gr-err.txt && grep -q "allowed: <= 15" /tmp/gr-err.txt \
  && echo "ok   production fan-out output" || { echo "FAIL production fan-out output"; fail=1; }

echo "# json"
newrepo; put Bad src/Bad.java; git add .
check "json exit" "$(run --staged --format json)" 1
[ "$(grep -o '^    "[a-z]*"' /tmp/gr-out.txt | head -8 | tr -d ' \n"')" = ruletargetbeforeafterlimitprinciplewhyfix ] \
  && echo "ok   field order" || { echo "FAIL field order"; fail=1; }
[ ! -s /tmp/gr-err.txt ] && echo "ok   stderr empty" || { echo "FAIL stderr not empty"; fail=1; }
python3 - /tmp/gr-out.txt "$here/../../shared/output.schema.json" <<'PY' && echo "ok   schema" || { echo "FAIL schema"; fail=1; }
import json, re, sys
out = json.load(open(sys.argv[1])); schema = json.load(open(sys.argv[2]))
try:
    import jsonschema; jsonschema.validate(out, schema); sys.exit(0)
except ImportError:
    pass
v = schema["properties"]["violations"]["items"]
rules = schema["$defs"]["ruleCode"]["enum"]
assert set(out) == set(schema["required"]) and out["tool"] == "onecx-guardrail" and out["runtime"] == "java"
assert isinstance(out["passed"], bool) and out["violations"]
for x in out["violations"]:
    assert set(x) == set(v["required"]) and x["rule"] in rules
    assert all(isinstance(x[k], str) for k in ("target", "principle", "why", "fix"))
    assert all(x[k] is None or isinstance(x[k], (int, float)) for k in ("before", "after", "limit"))
PY
exit $fail
