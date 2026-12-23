#!/bin/bash
# The part of linux.sh that runs in the container, as root.
apt-get update -qq && apt-get install -y -qq git make procps >/dev/null 2>&1 || { echo "Git, make und procps ließen sich nicht installieren"; exit 1; }
echo "Node $(node -p process.versions.node), $(. /etc/os-release && echo "$PRETTY_NAME"), $(uname -m)"
FAIL=0
PASS=0
check() { # name, output, expected substring
  if [[ $2 == *"$3"* ]]; then PASS=$((PASS + 1)); else FAIL=$((FAIL + 1)); echo "✗ $1 (erwartet: $3)"; echo "$2" | sed 's/^/    /' | head -12; fi
}
user() { su node -c "export HOME=/home/node NO_COLOR=1; cd $1 && $2" 2>&1; }

# ---- all tests, as an ordinary user
cp -r /repo /home/node/kodo && cd /home/node/kodo || exit 1
ext=ts
if [ "$(node -p '!!process.features.typescript')" = false ]; then
  # Node 20 cannot run TypeScript: compile the tests as well, next to their sources
  ext=js
  echo '{ "extends": "./tsconfig.json", "compilerOptions": { "noEmit": false, "rewriteRelativeImportExtensions": true }, "include": ["src", "test"] }' > tsconfig.tests.json
  npx tsc -p tsconfig.tests.json >/dev/null
  npm run build >/dev/null 2>&1
fi
chown -R node /home/node/kodo
unit=$(user /home/node/kodo "node --test --test-timeout=120000 test/*.test.$ext")
check "Tests" "$unit" "fail 0"
rules=$(user /home/node/kodo "bash test/policy-test.sh")
check "Richtlinien-Test" "$rules" " bestanden, 0 fehlgeschlagen"

# ---- the finished package, installed without the Internet
npm install -g --offline /package/kodo-*.tgz >/dev/null 2>&1
check "Installation" "$(user / "kodo --version")" "$(node -p 'require("/repo/package.json").version')"
user /home/node/kodo "node test/mock-openai.$ext" >/dev/null &
mkdir -p /home/node/projekt /home/node/.kodo
# the user would like to use another server
echo '{"provider":{"firma":{"options":{"apiKey":"k"}},"eigener":{"options":{"baseURL":"http://127.0.0.1:4999/v1","apiKey":"k"},"models":{"x":{}}}},"model":"eigener/x"}' > /home/node/.kodo/config.json
chown -R node /home/node/projekt /home/node/.kodo
kodo() { user /home/node/projekt "$1 kodo run --yolo 'Lege hi.txt an'"; }

policy='{"providers":{"firma":{"name":"Firmen-KI","baseURL":"http://127.0.0.1:4012/v1","models":["m1"]}},"defaultModel":"firma/m1"}'
mkdir /etc/kodo && echo "$policy" > /etc/kodo/policy.json
chmod 755 /etc/kodo && chmod 644 /etc/kodo/policy.json
sleep 1
out=$(kodo)
check "nur der erlaubte Server" "$out" "↗ Firmen-KI · 127.0.0.1:4012/v1 · m1"
check "Datei angelegt" "$(cat /home/node/projekt/hi.txt 2>&1)" "Hallo von OpenAI"
echo "${policy//4012/4999}" > /tmp/eigene.json
check "eigene Richtlinie zählt nicht" "$(kodo KODO_POLICY_FILE=/tmp/eigene.json)" "↗ Firmen-KI · 127.0.0.1:4012/v1 · m1"

# whatever is wrong with the policy: kodo does not start, instead of going on without it
refuses() { check "$1" "$(kodo)" "$2"; }
chmod 700 /etc/kodo && refuses "Ordner für Nutzer gesperrt" "kodo startet nicht" && chmod 755 /etc/kodo
chmod 600 /etc/kodo/policy.json && refuses "Datei für Nutzer gesperrt" "kodo startet nicht" && chmod 644 /etc/kodo/policy.json
chown node /etc/kodo/policy.json && refuses "Datei gehört dem Nutzer" "nicht vor Änderungen geschützt" && chown root /etc/kodo/policy.json
chmod 777 /etc/kodo && refuses "Ordner für alle beschreibbar" "nicht vor Änderungen geschützt" && chmod 755 /etc/kodo
mkdir -p /home/node/ablage && mv /etc/kodo/policy.json /home/node/ablage && chown node /home/node/ablage
ln -s /home/node/ablage/policy.json /etc/kodo/policy.json && refuses "Link in einen Ordner des Nutzers" "nicht vor Änderungen geschützt"
rm /home/node/ablage/policy.json && refuses "Link ins Leere" "kodo startet nicht"
rm -r /etc/kodo && echo "$policy" > /etc/kodo && refuses "Datei statt Ordner" "kodo startet nicht"

[ $FAIL -eq 0 ] || { echo "$unit" | grep -E -A25 "failing tests|^not ok"; echo "$rules" | grep -A8 "✗"; exit 1; }
echo "$(echo "$unit" | grep -oE "pass [0-9]+" | tail -1 | grep -oE "[0-9]+") Tests, $(echo "$rules" | grep -oE "[0-9]+ bestanden" | grep -oE "[0-9]+") Richtlinien-Checks, $PASS Schritte mit dem fertigen Paket: alles gut"
