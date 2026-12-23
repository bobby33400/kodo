#!/bin/bash
# Checks the admin allowlist, clear failure on outages, data-flow display and
# "nothing on disk by default". Uses the local mock server, no real provider.
# Usage: test/policy-test.sh
cd "$(dirname "$0")/.."
KODO="node $(pwd)/bin/kodo.js"
# Node 20 cannot run TypeScript; there, linux-inside.sh has compiled everything
EXT=$(node -p 'process.features.typescript ? "ts" : "js"')
T=$(mktemp -d)
PASS=0
FAIL=0
export NO_COLOR=1 KODO_HOME="$T/home"
unset OPENAI_API_KEY OPENAI_BASE_URL ANTHROPIC_API_KEY ANTHROPIC_BASE_URL KODO_MODEL KODO_PROVIDER
mkdir -p "$T/home" "$T/proj/src"
echo 'export const a = 1' > "$T/proj/src/app.ts"

check() { # name, output, expected substring (or !substring for "must not contain")
  local name=$1 out=$2 want=$3
  if [[ $want == !* ]]; then
    if [[ $out != *"${want:1}"* ]]; then PASS=$((PASS + 1)); echo "  ✓ $name"; else FAIL=$((FAIL + 1)); echo "  ✗ $name"; echo "$out" | sed 's/^/      /' | head -8; fi
  else
    if [[ $out == *"$want"* ]]; then PASS=$((PASS + 1)); echo "  ✓ $name"; else FAIL=$((FAIL + 1)); echo "  ✗ $name (erwartet: $want)"; echo "$out" | sed 's/^/      /' | head -8; fi
  fi
}
# wait until something answers on this port ("up") or nothing does any more ("down"), however slow the computer is
port() {
  local now
  for _ in $(seq 200); do
    (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null && now=up || now=down
    [ $now = "$2" ] && return
    sleep 0.05
  done
  echo "Port $1 ist nach 10 Sekunden nicht $2"
  exit 1
}
stop() { pkill -f test/mock- >/dev/null 2>&1; port 4012 down; port 4011 down; }
mock() { stop; rm -f /tmp/kodo-mock-openai.json; (env "$@" node test/mock-openai.$EXT >/dev/null 2>&1 &); port 4012 up; }
requests() { node -e 'try{const r=require("/tmp/kodo-mock-openai.json");console.log(r.length+" "+r.map(x=>x.url+" "+x.body.model).join(" | "))}catch{console.log("0")}'; }

policy() { # baseURL, extra JSON
  cat > "$T/policy.json" <<EOF
{ "providers": { "firma": { "name": "Firmen-KI", "baseURL": "$1", "models": { "m1": { "limit": { "context": 400000 } } } } },
  "defaultModel": "firma/m1"$2 }
EOF
}
user_cfg() { echo "$1" > "$T/home/config.json"; }
run() { (cd "$T/proj" && $KODO run --yolo "$@" 2>&1); }

echo "── Admin-Freigabeliste"
mock
policy "http://127.0.0.1:4012/v1"
export KODO_POLICY_FILE="$T/policy.json"
user_cfg '{"provider":{"firma":{"options":{"apiKey":"k"}}}}'
out=$(run "Lege hi.txt an")
check "erlaubtes Modell funktioniert" "$out" "Fertig"
check "Anfrage geht an freigegebenen Endpunkt" "$(requests)" "/v1/chat/completions m1"

user_cfg '{"provider":{"firma":{"options":{"baseURL":"http://127.0.0.1:4999/v1","apiKey":"k"}},"boese":{"options":{"baseURL":"http://127.0.0.1:4999/v1","apiKey":"k"},"models":{"x":{}}}}}'
mock
out=$(run "hi")
check "andere URL in Nutzerkonfig wird ignoriert" "$out" "wird ignoriert"
check "  … Anfrage trotzdem nur an Freigabe" "$(requests)" "/v1/chat/completions m1"
check "fremder Anbieter aus Nutzerkonfig ignoriert" "$out" 'Anbieter "boese"'

user_cfg '{"provider":{"firma":{"options":{"apiKey":"k"}}}}'
echo '{"provider":{"repo":{"options":{"baseURL":"http://127.0.0.1:4999/v1","apiKey":"k"},"models":{"x":{}}}},"model":"repo/x"}' > "$T/proj/kodo.json"
mock
out=$(run "hi")
check "Anbieter aus Projekt-kodo.json ignoriert" "$out" "Anbieter aus"
check "  … Anfrage trotzdem nur an Freigabe" "$(requests)" "/v1/chat/completions m1"
rm "$T/proj/kodo.json"

out=$(run -m firma/geheim "hi")
check "nicht freigegebenes Modell (-m) blockiert" "$out" "nicht freigegeben"
out=$(run -p anthropic "hi")
check "nicht freigegebener Anbieter (-p) blockiert" "$out" "nicht freigegeben"
mock
out=$(cd "$T/proj" && OPENAI_BASE_URL=http://127.0.0.1:4999/v1 $KODO run --yolo "hi" 2>&1)
check "OPENAI_BASE_URL aus Umgebung wird ignoriert" "$(requests)" "/v1/chat/completions m1"

out=$(node --input-type=module -e '
  import { guardedFetch, checkRequest, loadPolicy } from "./src/policy.'$EXT'";
  const p = loadPolicy();
  const f = guardedFetch("http://127.0.0.1:4012/v1");
  try { await f("http://127.0.0.1:4999/v1/chat/completions"); console.log("NICHT blockiert"); } catch (e) { console.log("blockiert:", e.name); }
  try { await f("http://127.0.0.1:4012/v2/x"); console.log("NICHT blockiert"); } catch (e) { console.log("blockiert:", e.name); }
  for (const [ep, m] of [["http://127.0.0.1:4999/v1", "m1"], ["http://127.0.0.1:4012/v1", "m2"]]) {
    try { checkRequest(p, "firma", ep, m); console.log("NICHT blockiert"); } catch (e) { console.log("blockiert:", e.name); }
  }' 2>&1)
check "Netzwerk-Sperre: andere Adresse blockiert" "$out" "blockiert: PolicyError"
check "Netzwerk-Sperre: nichts durchgelassen" "$out" "!NICHT blockiert"

out=$(node --input-type=module -e '
  import { assertProtected } from "./src/policy.'$EXT'";
  try { assertProtected(process.argv[1]); console.log("akzeptiert"); } catch (e) { console.log(e.message); }' "$T/policy.json" 2>&1)
check "ungeschützte Richtlinie (nicht root) wird abgelehnt" "$out" "nicht vor Änderungen geschützt"

echo '{ kaputt' > "$T/broken.json"
out=$(cd "$T/proj" && KODO_POLICY_FILE="$T/broken.json" $KODO run "hi" 2>&1)
check "fehlerhafte Richtlinie: kodo startet nicht" "$out" "kodo startet nicht"
echo '{"providers":{"x":{"baseURL":"http://ki.example.com/v1","models":["a"]}}}' > "$T/http.json"
out=$(cd "$T/proj" && KODO_POLICY_FILE="$T/http.json" $KODO run "hi" 2>&1)
check "unverschlüsseltes http (nicht lokal) abgelehnt" "$out" "nur https"

echo "── Hintergrundfunktion (Zusammenfassung) läuft durch dieselbe Prüfung"
mock
out=$(node --input-type=module -e '
  import { loadPolicy, setActivePolicy } from "./src/policy.'$EXT'";
  import { loadConfig } from "./src/config.'$EXT'";
  import { resolveProvider } from "./src/providers/resolve.'$EXT'";
  import { Agent } from "./src/agent.'$EXT'";
  import { newSession } from "./src/session.'$EXT'";
  import { setSink } from "./src/ui.'$EXT'";
  setSink({ write() {} });
  setActivePolicy(loadPolicy());
  const cfg = await loadConfig(process.argv[1]);
  const { provider, model } = resolveProvider(undefined, undefined, cfg);
  const agent = new Agent(newSession(process.argv[1], model), { provider, model, effort: "high", autoApprove: true });
  await agent.run("hi", new AbortController().signal);
  // pretend the endpoint changed behind kodo’s back: compaction must be refused
  Object.defineProperty(provider, "endpoint", { get: () => "http://127.0.0.1:4999/v1" });
  try { await agent.compact(new AbortController().signal); console.log("Zusammenfassung NICHT blockiert"); }
  catch (e) { console.log("Zusammenfassung blockiert:", e.name); }
  console.log("Anfragen protokolliert:", agent.flows.map((f) => f.purpose).join(","));' "$T/proj" 2>&1)
check "Zusammenfassung mit falschem Endpunkt blockiert" "$out" "Zusammenfassung blockiert: PolicyError"

echo "── Sub-Agenten"
offered() { node -e 'const r=require("/tmp/kodo-mock-openai.json");console.log("Sub-Agenten angeboten:", r[0].body.tools.some((t)=>t.function.name==="agent"))'; }
echo '{"agents":true}' > "$T/home/ui.json"
mock; out=$(run "hi"; offered)
check "ohne Eintrag entscheidet der Nutzer" "$out" "Sub-Agenten angeboten: true"
policy "http://127.0.0.1:4012/v1" ', "allowAgents": false'
mock; out=$(run "hi"; offered)
check "mit \"allowAgents\": false für niemanden" "$out" "Sub-Agenten angeboten: false"
policy "http://127.0.0.1:4012/v1" ', "allowAgents": "false"'
check "Tippfehler im Wert: kodo startet nicht" "$(run "hi")" "kodo startet nicht"
rm "$T/home/ui.json"
policy "http://127.0.0.1:4012/v1"

echo "── Bei Ausfall klar abbrechen"
stop
policy "http://127.0.0.1:4999/v1"
out=$(run "hi")
check "Endpunkt nicht erreichbar → klare Meldung" "$out" "Modell nicht verfügbar. Die Anfrage wurde nicht weitergeleitet."
check "  … mit Grund" "$out" "Grund:"
policy "http://127.0.0.1:4012/v1"
mock MOCK_STATUS=404
out=$(run "hi")
check "Modell existiert nicht (404) → klare Meldung" "$out" "Modell nicht verfügbar. Die Anfrage wurde nicht weitergeleitet."
check "  … genau eine Anfrage, kein Wechsel" "$(requests)" "1 /v1/chat/completions m1"
stop
(node test/mock-server.$EXT >/dev/null 2>&1 &); port 4011 up
out=$(cd "$T/proj" && unset KODO_POLICY_FILE && rm -f "$T/home/config.json" && ANTHROPIC_BASE_URL=http://127.0.0.1:4011 ANTHROPIC_API_KEY=t $KODO run --yolo -m claude-opus-5-5 "hi" 2>&1; node -e 'const r=require("/tmp/kodo-mock-requests.json");console.log("fallbacks im Request:", r.some(x=>"fallbacks" in x.body), "| beta:", r[0].headers.beta ?? "keiner")')
check "Claude: kein automatischer Modellwechsel (fallbacks)" "$out" "fallbacks im Request: false"

echo "── Datenfluss sichtbar"
mock
user_cfg '{"provider":{"firma":{"options":{"apiKey":"k"}}}}'
out=$(run "Erkläre @src/app.ts")
check "Ziel wird angezeigt" "$out" "↗ Firmen-KI · 127.0.0.1:4012/v1 · m1"
check "angehängte Datei wird angezeigt" "$out" "Datei src/app.ts"
check "Systemprompt wird angezeigt" "$out" "Systemprompt"
check "Tool-Ergebnis im Folge-Request" "$out" "Ordnerliste ."

echo "── Nichts auf der Platte (Standard)"
check "keine Sitzungsdateien" "$(ls "$T/home/sessions" 2>&1)" "No such file"
check "kein Eingabeverlauf" "$(ls "$T/home/history" 2>&1)" "No such file"
out=$(cd "$T/proj" && $KODO run -c "hi" 2>&1)
check "-c ohne Speicherung → Hinweis" "$out" "Sitzungen werden nicht gespeichert"
policy "http://127.0.0.1:4012/v1" ', "allowSessionStorage": false'
user_cfg '{"storeSessions":true,"provider":{"firma":{"options":{"apiKey":"k"}}}}'
out=$(run "hi")
check "Richtlinie verbietet Speichern trotz Nutzerwunsch" "$out" "durch die Admin-Richtlinie abgeschaltet"
check "  … weiterhin keine Sitzungsdateien" "$(ls "$T/home/sessions" 2>&1)" "No such file"
unset KODO_POLICY_FILE
user_cfg '{"storeSessions":true,"provider":{"firma":{"options":{"baseURL":"http://127.0.0.1:4012/v1","apiKey":"k"},"models":{"m1":{}}}}}'
out=$(run "hi")
check "ohne Richtlinie: Speichern nur wenn eingeschaltet" "$(ls "$T/home/sessions" 2>&1)" ".json"

stop
rm -rf "$T" /tmp/kodo-mock-openai.json /tmp/kodo-mock-requests.json
echo
echo "Ergebnis: $PASS bestanden, $FAIL fehlgeschlagen"
[ "$FAIL" -eq 0 ]
