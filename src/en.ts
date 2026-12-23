/** English texts. The key is the German original with {0}, {1} … for inserted values. */
export const en: Record<string, string> = {
  "\nOb der Anbieter Daten speichert oder zum Training nutzt, regeln seine Bedingungen – nicht kodo.\n":
    "\nWhether the provider stores data or trains on it is governed by its terms – not by kodo.\n",
  "\n[… Diff gekürzt]":
    "\n[… diff shortened]",
  "\nneue Datei {0} ({1} Bytes)\n":
    "\nnew file {0} ({1} bytes)\n",
  "\n{0} – Terminal-Coding-Agent\n\n{1}\n  kodo                       interaktive Sitzung im aktuellen Ordner\n  kodo run \"<aufgabe>\"       einmalig ausführen und beenden\n  kodo -c                    letzte Sitzung in diesem Ordner fortsetzen\n  kodo setup                 Anbieter, API-Key und Modell einrichten\n  kodo doctor                prüfen, ob alles funktioniert\n\n{2}\n  -p, --provider <name>      anthropic | openai | eigener Anbieter aus der Konfiguration\n  -m, --model <id>           Modell, auch als \"anbieter/modell\" (z. B. firma/modell-a)\n  -e, --effort <stufe>       low | medium | high | xhigh | max\n                             (Claude: Standard high; OpenAI/kompatible: nur wenn angegeben)\n  -d, --dir <pfad>           Projektordner (Standard: aktueller Ordner)\n  -c, --continue             letzte Sitzung fortsetzen\n  -s, --session <id>         bestimmte Sitzung laden\n      --plan                 im Plan-Modus starten (nur lesen)\n      --yolo                 ohne Rückfragen arbeiten (gesperrte Befehle bleiben gesperrt)\n      --classic              zeilenweise Ansicht statt Vollbild (auch: KODO_UI=classic)\n  -v, --version              Version anzeigen\n  -h, --help\n\n{3}\n  /   Befehlsmenü ({4})\n  @   Datei anhängen      !   Shell-Befehl      Tab   Plan/Build wechseln\n\n{5}\n  Claude:  ANTHROPIC_API_KEY setzen (oder per `ant auth login` anmelden)\n  OpenAI:  OPENAI_API_KEY setzen\n  Kompatible Server (Ollama, OpenRouter, LM Studio …): zusätzlich OPENAI_BASE_URL,\n           z. B. OPENAI_BASE_URL=http://localhost:11434/v1 kodo -p openai -m qwen3-coder\n  Eigene Anbieter dauerhaft: ~/.kodo/config.json (gleiches Format wie opencode, siehe README)\n":
    "\n{0} – terminal coding agent\n\n{1}\n  kodo                       interactive session in the current folder\n  kodo run \"<task>\"          run once and exit\n  kodo -c                    continue the last session in this folder\n  kodo setup                 set up provider, API key and model\n  kodo doctor                check that everything works\n\n{2}\n  -p, --provider <name>      anthropic | openai | your own provider from the configuration\n  -m, --model <id>           model, also as \"provider/model\" (e.g. company/model-a)\n  -e, --effort <level>       low | medium | high | xhigh | max\n                             (Claude: default high; OpenAI/compatible: only if given)\n  -d, --dir <path>           project folder (default: current folder)\n  -c, --continue             continue the last session\n  -s, --session <id>         load a specific session\n      --plan                 start in plan mode (read-only)\n      --yolo                 work without asking (blocked commands stay blocked)\n      --classic              line-by-line view instead of full screen (also: KODO_UI=classic)\n  -v, --version              show the version\n  -h, --help\n\n{3}\n  /   command menu ({4})\n  @   attach a file       !   shell command     Tab   switch plan/build\n\n{5}\n  Claude:  set ANTHROPIC_API_KEY (or sign in with `ant auth login`)\n  OpenAI:  set OPENAI_API_KEY\n  Compatible servers (Ollama, OpenRouter, LM Studio …): also set OPENAI_BASE_URL,\n           e.g. OPENAI_BASE_URL=http://localhost:11434/v1 kodo -p openai -m qwen3-coder\n  Your own providers permanently: ~/.kodo/config.json (same format as opencode, see README)\n",
  "\n… ({0} Zeilen gesamt)":
    "\n… ({0} lines in total)",
  "\n↻ Verbindung/Tool-Eingabe fehlerhaft, neuer Versuch …\n":
    "\n↻ Connection or tool input failed, trying again …\n",
  "\n⏹ abgebrochen\n":
    "\n⏹ aborted\n",
  "\n⚠ Prüfung schlägt nach {0} Korrekturversuchen weiter fehl.\n":
    "\n⚠ The check still fails after {0} attempts to fix it.\n",
  "\n✖ Antwort am Token-Limit abgeschnitten – Tool-Aufruf wird nicht ausgeführt.\n":
    "\n✖ Answer cut off at the token limit – the tool call is not executed.\n",
  "\n✖ Das Modell hat diese Anfrage abgelehnt.\n":
    "\n✖ The model declined this request.\n",
  "\n⟲ {0} – komprimiere den bisherigen Verlauf …\n":
    "\n⟲ {0} – condensing the conversation so far …\n",
  "\u001b[90m  {0}/{1} · ↑↓ wählen · Tab/Enter übernehmen · Esc schließen\u001b[0m":
    "\u001b[90m  {0}/{1} · ↑↓ choose · Tab/Enter accept · Esc close\u001b[0m",
  "\u001b[90m  ↑↓ wählen · Tab/Enter übernehmen · Esc schließen\u001b[0m":
    "\u001b[90m  ↑↓ choose · Tab/Enter accept · Esc close\u001b[0m",
  "    (nichts Neues – nur der bisherige Verlauf)\n":
    "    (nothing new – only the previous conversation)\n",
  "    Binärdatei: {0} → {1} Bytes\n":
    "    Binary file: {0} → {1} bytes\n",
  "    gesamt gesendet: {0} (bei jeder Anfrage geht der ganze bisherige Verlauf mit)\n":
    "    total sent: {0} (every request includes the whole conversation so far)\n",
  "    … {0} weitere Zeilen nicht gezeigt – mit v vollständig anzeigen\n":
    "    … {0} more lines not shown – press v to show everything\n",
  "    ⚠ Nicht alle Änderungen dieses Befehls konnten für /undo gesichert werden.\n":
    "    ⚠ Not all changes made by this command could be saved for /undo.\n",
  "    ⚠ {0} enthält vermutlich Zugangsdaten. Der Inhalt ginge an {1}.\n":
    "    ⚠ {0} probably contains credentials. Its content would go to {1}.\n",
  "   gesamt {0}":
    "   total {0}",
  "   neu: ":
    "   new: ",
  "   {0}↑↓ wählen · Tab/Enter übernehmen · Esc schließen":
    "   {0}↑↓ choose · Tab/Enter accept · Esc close",
  "  (Testdatei, nicht systemweit geschützt)":
    "  (test file, not protected system-wide)",
  "  /undo force stellt auch diese Dateien wieder her – spätere Änderungen darin gehen dann verloren.\n":
    "  /undo force restores these files too – later edits in them are lost.\n",
  "  Grund: {0}\n":
    "  Reason: {0}\n",
  "  Jede Anfrage wird vor dem Senden gegen diese Liste geprüft; andere Adressen blockiert kodo.\n":
    "  Every request is checked against this list before it is sent; kodo blocks other addresses.\n",
  "  nicht zugestellt":
    "  not delivered",
  "  {0} {1}\n    Endpunkt: {2}\n    Modelle:  {3}\n":
    "  {0} {1}\n    Endpoint: {2}\n    Models:   {3}\n",
  " (Fehler)":
    " (error)",
  " (Größe des Kontextfensters unbekannt – in der Konfiguration unter limit.context angeben)":
    " (context window size unknown – set limit.context in the configuration)",
  " (ab Zeile {0})":
    " (from line {0})",
  " FREIGABE ":
    " APPROVAL ",
  " SUCHE ":
    " SEARCH ",
  " [ein gestarteter Hintergrundprozess läuft weiter, bis kodo endet]":
    " [a background process it started keeps running until kodo exits]",
  " oder setze {0}.":
    " or set {0}.",
  " · Hintergrundprozess läuft, bis kodo endet":
    " · background process runs until kodo exits",
  " · Sitzung {0}":
    " · Session {0}",
  " · gesamt {0}":
    " · total {0}",
  " · ⌃O Details {0} · ⌃F suchen · ⌃P/⌃N Nachrichten":
    " · ⌃O {0} details · ⌃F search · ⌃P/⌃N messages",
  " ⏎ senden · ⌃J neue Zeile · / Befehle ":
    " ⏎ send · ⌃J new line · / commands ",
  "\"defaultModel\" {0} ist selbst nicht freigegeben":
    "\"defaultModel\" {0} is not allowed itself",
  "\"allowAgents\" muss true oder false sein": "\"allowAgents\" must be true or false",
  "\"denyCommands\" muss eine Liste von Texten sein":
    "\"denyCommands\" must be a list of texts",
  "\"providers\" fehlt oder ist leer":
    "\"providers\" is missing or empty",
  "(Auswahlmenü in diesem Terminal nicht verfügbar – /help zeigt alle Befehle)\n":
    "(Menu not available in this terminal – /help lists all commands)\n",
  "(keine)":
    "(none)",
  "(leer)":
    "(empty)",
  "(leere Datei)":
    "(empty file)",
  "(nur im Arbeitsspeicher, wird nirgends gespeichert)":
    "(in memory only, not stored anywhere)",
  "(ungültige Eingabe)":
    "(invalid input)",
  "+{0} weitere":
    "+{0} more",
  "/ Befehle · @ Dateien · ! Shell · Strg+C bricht ab · Strg+D beendet":
    "/ commands · @ files · ! shell · Ctrl+C aborts · Ctrl+D quits",
  "<file path=\"{0}\">(zu groß zum Anhängen: {1} Bytes – bei Bedarf mit read_file in Teilen lesen)</file>":
    "<file path=\"{0}\">(too large to attach: {1} bytes – read it in parts with read_file if needed)</file>",
  "AGENTS.md für dieses Projekt anlegen lassen":
    "have an AGENTS.md written for this project",
  "API-Fehler {0}: {1}":
    "API error {0}: {1}",
  "Abgebrochen":
    "Aborted",
  "Admin-Freigabeliste und Speicher-Einstellungen anzeigen":
    "show the admin allowlist and storage settings",
  "Admin-Richtlinie {0} kann nicht gelesen werden: {1}. kodo startet nicht.":
    "Admin policy {0} cannot be read: {1}. kodo does not start.",
  "Admin-Richtlinie {0}: {1}. kodo startet nicht.":
    "Admin policy {0}: {1}. kodo does not start.",
  "Adresse für \"{0}\" aus ~/.kodo/config.json wird ignoriert – es gilt {1} aus der Admin-Richtlinie.":
    "Address for \"{0}\" from ~/.kodo/config.json is ignored – {1} from the admin policy applies.",
  "Aktuelles Ziel":
    "Current destination",
  "Alle Änderungen":
    "All changes",
  "Analysiere dieses Projekt und lege im Projektordner eine Datei AGENTS.md an (oder verbessere die vorhandene). Sie ist für Coding-Agents gedacht und soll kurz und konkret enthalten:\n- Zweck des Projekts in 1–2 Sätzen\n- Aufbau: wichtige Ordner und Dateien\n- Befehle für Installation, Build, Tests, Lint und Start (nur solche, die es wirklich gibt)\n- Code-Stil und Konventionen, die du im Code siehst\nSchau dir dafür zuerst die Projektdateien an (package.json, README, Konfigurationsdateien, einige Quelldateien).":
    "Analyze this project and create an AGENTS.md in the project folder (or improve the existing one). It is meant for coding agents and should be short and specific:\n- Purpose of the project in 1–2 sentences\n- Structure: important folders and files\n- Commands for install, build, tests, lint and start (only those that really exist)\n- Code style and conventions you see in the code\nLook at the project files first (package.json, README, configuration, some source files).",
  "Anbieter \"{0}\"":
    "Provider \"{0}\"",
  "Anbieter \"{0}\" aus ~/.kodo/config.json wird ignoriert – nicht in der Admin-Richtlinie.":
    "Provider \"{0}\" from ~/.kodo/config.json is ignored – not in the admin policy.",
  "Anbieter \"{0}\" in der Konfiguration hat keine baseURL.":
    "Provider \"{0}\" has no baseURL in the configuration.",
  "Anbieter \"{0}\" ist nicht freigegeben. Die Anfrage wurde nicht gesendet.":
    "Provider \"{0}\" is not allowed. The request was not sent.",
  "Anbieter \"{0}\": keine Modelle freigegeben (\"models\")":
    "Provider \"{0}\": no models allowed (\"models\")",
  "Anbieter \"{0}\": unbekannter type \"{1}\"":
    "Provider \"{0}\": unknown type \"{1}\"",
  "Anbieter aus {0} werden ignoriert – Anbieter dürfen nur in {1} oder in der Admin-Richtlinie stehen.":
    "Providers from {0} are ignored – providers may only be set in {1} or in the admin policy.",
  "Anbieter kommen aus ~/.kodo/config.json.":
    "Providers come from ~/.kodo/config.json.",
  "Anbieter wechseln":
    "switch provider",
  "Anbieter: {0} · Modell: {1}\n":
    "Provider: {0} · Model: {1}\n",
  "Auftrag: Verlauf zusammenfassen":
    "Task: summarize the conversation",
  "Bash ausführen?":
    "Run Bash command?",
  "Befehle":
    "Commands",
  "Befehlsregeln aus {0} werden ignoriert – sie dürfen nur in {1} stehen.":
    "Command rules from {0} are ignored – they may only be set in {1}.",
  "Blau":
    "blue",
  "Blockiert: Der Server wollte die Anfrage an {0} weiterleiten. Sie wurde dort nicht gesendet.":
    "Blocked: the server wanted to redirect the request to {0}. It was not sent there.",
  "Blockiert: {0} liegt außerhalb des freigegebenen Endpunkts {1}.":
    "Blocked: {0} is outside the allowed endpoint {1}.",
  "Build-Modus: Dateien ändern und Befehle ausführen":
    "build mode: change files and run commands",
  "DATENSCHUTZ":
    "PRIVACY",
  "Das Modell hat keine Nachricht geliefert. Mit /commit <nachricht> selbst angeben.\n":
    "The model did not return a message. Provide one with /commit <message>.\n",
  "Das Modell hat keine Zusammenfassung geliefert.":
    "The model did not return a summary.",
  "Datei anhängen":
    "attach a file",
  "Datei ist keine UTF-8-Textdatei und kann nicht bearbeitet werden":
    "File is not a UTF-8 text file and cannot be edited",
  "Datei nicht gefunden: {0}":
    "File not found: {0}",
  "Datei {0}":
    "File {0}",
  "Dateinamen ({0})":
    "File names ({0})",
  "Dateiänderungen der letzten Antwort rückgängig machen":
    "undo the file changes of the last answer",
  "Datenfluss dieser Sitzung":
    "Data flow of this session",
  "Denktiefe ändern (low … max)":
    "change thinking depth (low … max)",
  "Der Benutzer hat abgelehnt und schreibt: {0}":
    "The user declined and writes: {0}",
  "Der Benutzer hat diesen Tool-Aufruf abgelehnt.":
    "The user declined this tool call.",
  "Die Admin-Richtlinie {0} ist nicht vor Änderungen geschützt: {1} muss root gehören und darf nur von root beschreibbar sein. kodo startet aus Sicherheitsgründen nicht.":
    "The admin policy {0} is not protected against changes: {1} must belong to root and be writable only by root. For safety, kodo does not start.",
  "Die Datei wurde inzwischen von jemand anderem geändert. Bitte neu lesen und erneut versuchen.":
    "The file was changed by someone else in the meantime. Please read it again and retry.",
  "Durch eine Regel gesperrt (\"{0}\"). Der Befehl wurde nicht ausgeführt.":
    "Blocked by a rule (\"{0}\"). The command was not run.",
  "Eingabeverlauf ist durch die Admin-Richtlinie abgeschaltet.":
    "Input history is turned off by the admin policy.",
  "Eintrag":
    "entry",
  "Einträge":
    "entries",
  "Endpunkt {0} ist für \"{1}\" nicht freigegeben (erlaubt: {2}). Die Anfrage wurde nicht gesendet.":
    "Endpoint {0} is not allowed for \"{1}\" (allowed: {2}). The request was not sent.",
  "Ergebnis {0}":
    "Result {0}",
  "Erlaubt: {0}\n":
    "Allowed: {0}\n",
  "Fahre jetzt mit der aktuellen Aufgabe aus der Zusammenfassung fort.":
    "Now continue with the current task from the summary.",
  "Farbschema wechseln (auto folgt dem Terminal)":
    "switch color theme (auto follows the terminal)",
  "Farbschema: {0}\n":
    "Theme: {0}\n",
  "Fasse die bisherige Unterhaltung so zusammen, dass die Arbeit in einem neuen Kontext nahtlos weitergehen kann. Rufe dafür keine Tools auf. Schreibe in der Sprache des Benutzers und sei konkret (Dateipfade, Funktionsnamen, Fehlermeldungen, Befehle).\n\nGliederung:\n1. Ziel und Anfragen des Benutzers (inkl. der aktuellen, noch offenen Anfrage)\n2. Wichtige Erkenntnisse über das Projekt\n3. Geänderte und angelegte Dateien mit ihrem jetzigen Stand\n4. Ausgeführte Befehle und Ergebnisse (Tests, Builds, Fehler)\n5. Getroffene Entscheidungen und Wünsche des Benutzers\n6. Offene Punkte und nächste Schritte":
    "Summarize the conversation so far so that work can continue seamlessly in a fresh context. Do not call any tools for this. Write in the user's language and be specific (file paths, function names, error messages, commands).\n\nStructure:\n1. The user's goal and requests (including the current, still open one)\n2. Key findings about the project\n3. Changed and created files and their current state\n4. Commands run and their results (tests, builds, errors)\n5. Decisions made and the user's preferences\n6. Open points and next steps",
  "Fehler von {0} {1}: {2}":
    "Error from {0} {1}: {2}",
  "Fehler: {0}":
    "Error: {0}",
  "Für Anbieter \"{0}\" ist kein Modell angegeben (-m oder \"models\" in der Konfiguration).":
    "No model given for provider \"{0}\" (-m or \"models\" in the configuration).",
  "Für Anbieter \"{0}\" sind in der Konfiguration keine Modelle eingetragen (\"models\").":
    "Provider \"{0}\" has no models in the configuration (\"models\").",
  "Geheime Datei {0} an {1} senden?":
    "Send secret file {0} to {1}?",
  "Git-Diff für die Commit-Nachricht":
    "Git diff for the commit message",
  "Grün":
    "green",
  "Hinweis von kodo":
    "Note from kodo",
  "Hinweis: Änderungen durch Shell-Befehle lassen sich nur in Git-Projekten zurücknehmen.\n":
    "Note: changes made by shell commands can only be undone in Git projects.\n",
  "Im Plan-Modus nicht erlaubt (nur lesende Tools). Schlage die Änderung stattdessen vor.":
    "Not allowed in plan mode (read-only tools). Propose the change instead.",
  "Immer ({0})":
    "Always ({0})",
  "In der Sitzung":
    "In a session",
  "In {0} ist bei keinem Anbieter ein Modell eingetragen (\"models\").":
    "No provider in {0} has a model (\"models\").",
  "Ja":
    "Yes",
  "KONTEXT":
    "CONTEXT",
  "Kein API-Key für \"{0}\". Trag ihn in ~/.kodo/config.json unter provider.{1}.options.apiKey ein":
    "No API key for \"{0}\". Add it in ~/.kodo/config.json under provider.{1}.options.apiKey",
  "Kein Git-Projekt.\n":
    "Not a Git project.\n",
  "Keine Admin-Richtlinie aktiv.":
    "No admin policy active.",
  "Keine Antwort vom Server":
    "No answer from the server",
  "Keine Treffer":
    "No matches",
  "Keine Verbindung zu {0}: {1}":
    "No connection to {0}: {1}",
  "Keine automatische Prüfung. Beispiel: /check npm test\n":
    "No automatic check. Example: /check npm test\n",
  "Keine gespeicherten Sitzungen für diesen Ordner.\n":
    "No saved sessions for this folder.\n",
  "Keine Änderungen.\n":
    "No changes.\n",
  "Key für {0} ungültig oder fehlt (Server: {1}). apiKey in der Konfiguration prüfen.":
    "Key for {0} invalid or missing (server: {1}). Check apiKey in the configuration.",
  "Konfiguration {0} ist kein gültiges JSON: {1}":
    "Configuration {0} is not valid JSON: {1}",
  "Kontext fast voll":
    "Context almost full",
  "Kontext voll":
    "Context full",
  "Kontext {0}{1}":
    "Context {0}{1}",
  "Kontext {0}{1} / {2} ({3} %)":
    "Context {0}{1} / {2} ({3}%)",
  "Kontext: noch nicht gemessen":
    "Context: not measured yet",
  "Laden mit /load <id>\n":
    "Load one with /load <id>\n",
  "MODELL":
    "MODEL",
  "MODUS":
    "MODE",
  "Modell":
    "Model",
  "Modell \"{0}\"":
    "Model \"{0}\"",
  "Modell \"{0}\" aus der Konfiguration ist nicht freigegeben – es gilt der Standard der Admin-Richtlinie.":
    "Model \"{0}\" from the configuration is not allowed – the admin policy's default applies.",
  "Modell \"{0}/{1}\"":
    "Model \"{0}/{1}\"",
  "Modell \"{0}/{1}\" ist durch die Admin-Richtlinie nicht freigegeben.":
    "Model \"{0}/{1}\" is not allowed by the admin policy.",
  "Modell \"{0}/{1}\" ist nicht freigegeben. Die Anfrage wurde nicht gesendet.":
    "Model \"{0}/{1}\" is not allowed. The request was not sent.",
  "Modell nicht gefunden: {0} (mit -m ein anderes wählen)":
    "Model not found: {0} (choose another with -m)",
  "Modell nicht verfügbar. Die Anfrage wurde nicht weitergeleitet.":
    "Model unavailable. The request was not forwarded.",
  "Modell oder Endpunkt nicht gefunden: {0}":
    "Model or endpoint not found: {0}",
  "Modell wechseln (auch anbieter/modell)":
    "switch model (also provider/model)",
  "Modus":
    "Mode",
  "Modus: ":
    "Mode: ",
  "Nach Dateiänderungen läuft: {0}\n":
    "Runs after file changes: {0}\n",
  "Nachricht":
    "Message",
  "Nachricht an kodo …":
    "Message to kodo …",
  "Nein":
    "No",
  "Neue Datei":
    "New file",
  "Neue Sitzung gestartet.\n":
    "New session started.\n",
  "Nicht angemeldet: ANTHROPIC_API_KEY setzen oder `ant auth login` ausführen.":
    "Not signed in: set ANTHROPIC_API_KEY or run `ant auth login`.",
  "Nicht dabei (mögliche Zugangsdaten): {0}\n":
    "Left out (possible credentials): {0}\n",
  "Nicht erlaubt: Diese Datei enthält vermutlich Zugangsdaten und braucht eine ausdrückliche Freigabe des Benutzers.":
    "Not allowed: this file probably contains credentials and needs the user's explicit approval.",
  "Nicht erlaubt: kodo läuft nicht-interaktiv ohne --yolo.":
    "Not allowed: kodo is running non-interactively without --yolo.",
  "Nicht gefunden, nicht angehängt: {0}\n":
    "Not found, not attached: {0}\n",
  "Nicht gezeigt (mögliche Zugangsdaten): {0}\n":
    "Not shown (possible credentials): {0}\n",
  "Nichts rückgängig zu machen.\n":
    "Nothing to undo.\n",
  "Nichts zu committen.\n":
    "Nothing to commit.\n",
  "Noch keine Anfrage gesendet.\n":
    "No request sent yet.\n",
  "Noch keine Antwort zum Kopieren.\n":
    "No answer to copy yet.\n",
  "Noch nichts zum Zusammenfassen.\n":
    "Nothing to summarize yet.\n",
  "OpenAI-Key ungültig oder fehlt (Server: {0}). OPENAI_API_KEY prüfen.":
    "OpenAI key invalid or missing (server: {0}). Check OPENAI_API_KEY.",
  "Ordnerliste {0}":
    "Folder listing {0}",
  "Pfad führt über eine Verknüpfung aus dem Projekt heraus: {0}":
    "Path leaves the project through a link: {0}",
  "Pfad führt über eine Verknüpfung ins Leere: {0}":
    "Path goes through a link that points nowhere: {0}",
  "Pfad liegt außerhalb des Projekts: {0}":
    "Path is outside the project: {0}",
  "Pfad nicht auflösbar: {0}":
    "Path cannot be resolved: {0}",
  "Plan-Modus: nur lesen und planen (Tab wechselt)":
    "plan mode: read and plan only (Tab switches)",
  "Projekt":
    "Project",
  "Projekt-Befehl":
    "project command",
  "Prüfergebnis":
    "Check result",
  "Prüfung":
    "Check",
  "Prüfung ausführen?":
    "Run check?",
  "Prüfung nach Dateiänderungen festlegen, z. B. npm test":
    "set a check to run after file changes, e.g. npm test",
  "Prüfung {0}":
    "Check {0}",
  "Rate-Limit erreicht – kurz warten und erneut versuchen.":
    "Rate limit reached – wait a moment and try again.",
  "Rate-Limit oder Guthaben erschöpft: {0}":
    "Rate limit reached or no credit left: {0}",
  "Rückfragen vor Änderungen an/aus schalten":
    "turn questions before changes on or off",
  "Rückfragen vor Änderungen sind wieder an.\n":
    "Questions before changes are on again.\n",
  "SITZUNG":
    "SESSION",
  "Schreibe eine Commit-Nachricht für den folgenden Diff. Erste Zeile höchstens 72 Zeichen, im Imperativ, ohne Punkt am Ende. Danach nur wenn nötig eine Leerzeile und kurze Stichpunkte zum Warum. Richte dich in Sprache und Stil nach den letzten Commits. Antworte nur mit der Nachricht, ohne Anführungszeichen oder Code-Block.":
    "Write a commit message for the following diff. First line at most 72 characters, imperative, no period at the end. Then, only if needed, a blank line and short bullet points about why. Follow the language and style of the recent commits. Reply with the message only, without quotes or a code block.",
  "Shell-Ausgabe von `{0}`":
    "Shell output of `{0}`",
  "Shell-Befehl":
    "Shell command",
  "Signal, wenn kodo fertig ist oder eine Freigabe braucht":
    "signal when kodo is done or needs approval",
  "Signal: {0}\n":
    "Signal: {0}\n",
  "Sitzung {0} fortgesetzt: {1}\n":
    "Session {0} continued: {1}\n",
  "Sitzung {0} fortgesetzt: {1}\n\n":
    "Session {0} continued: {1}\n\n",
  "Sitzung {0} geladen: {1}\n":
    "Session {0} loaded: {1}\n",
  "Sitzung {0} gespeichert · fortsetzen mit: kodo -c\n":
    "Session {0} saved · continue with: kodo -c\n",
  "Sitzung {0} nicht gefunden.\n":
    "Session {0} not found.\n",
  "Sitzungen werden nicht gespeichert (Standard: keine Prompts und kein Code auf der Platte). Einschalten mit \"storeSessions\": true in ~/.kodo/config.json.":
    "Sessions are not saved (default: no prompts and no code on disk). Turn on with \"storeSessions\": true in ~/.kodo/config.json.",
  "Sitzungsspeicherung ist durch die Admin-Richtlinie abgeschaltet.":
    "Session storage is turned off by the admin policy.",
  "So committen?":
    "Commit like this?",
  "Speicher-Einstellungen aus {0} werden ignoriert.":
    "Storage settings from {0} are ignored.",
  "Speicherung":
    "Storage",
  "Standard bei Claude":
    "default for Claude",
  "Suchtreffer für /{0}/":
    "Search matches for /{0}/",
  "Systemprompt":
    "System prompt",
  "Systemprompt (Arbeitsordner, Plattform{0})":
    "System prompt (working folder, platform{0})",
  "Text eingeben":
    "type some text",
  "Token-Verbrauch, Kosten und Kontext-Auslastung":
    "token usage, cost and context",
  "Tool-Ergebnis":
    "Tool result",
  "1 Treffer":
    "1 match",
  "{0} Treffer":
    "{0} matches",
  "Unbekannter Anbieter: {0} (verfügbar: anthropic, openai). Eigene Anbieter in {1} eintragen.":
    "Unknown provider: {0} (available: anthropic, openai). Add your own providers in {1}.",
  "Unbekannter Befehl /{0} – tippe / für das Menü oder /help.\n":
    "Unknown command /{0} – type / for the menu or /help.\n",
  "Unterhaltung als Markdown-Datei speichern":
    "save the conversation as a Markdown file",
  "Verfügbar: {0}\n":
    "Available: {0}\n",
  "Verlauf zusammenfassen, um Kontext freizumachen":
    "summarize the conversation to free up context",
  "Vom Benutzer abgebrochen":
    "Aborted by the user",
  "Vorgemerkte Dateien":
    "Staged files",
  "Welche Sitzung? /load <id> – Liste mit /sessions\n":
    "Which session? /load <id> – see /sessions\n",
  "Zeile":
    "line",
  "Zeilen":
    "lines",
  "Zusammenfassung des Verlaufs":
    "Summary of the conversation",
  "[Automatische Prüfung nach deinen Änderungen ist fehlgeschlagen. Behebe die Ursache; ändere nicht die Prüfung selbst. Wenn der Fehler nichts mit deiner Änderung zu tun hat, sag das.]\n\n{0}":
    "[The automatic check after your changes failed. Fix the cause; do not change the check itself. If the failure has nothing to do with your change, say so.]\n\n{0}",
  "[Der Benutzer hat im Projektordner `{0}` ausgeführt ({1}). Ausgabe:]\n```\n{2}\n```":
    "[The user ran `{0}` in the project folder ({1}). Output:]\n```\n{2}\n```",
  "[Hinweis von kodo: Der Benutzer hat mit /undo Dateiänderungen deiner letzten Antwort rückgängig gemacht: {0}. Diese Dateien sind wieder im vorherigen Zustand.]":
    "[Note from kodo: The user undid file changes from your last answer with /undo: {0}. These files are back to their previous state.]",
  "[Timeout – Prozess und alle Kindprozesse beendet]":
    "[Timeout – process and all its children ended]",
  "[Zusammenfassung der bisherigen Unterhaltung – der ältere Verlauf wurde komprimiert, um Platz zu sparen]":
    "[Summary of the conversation so far – older history was condensed to save space]",
  "[vom Benutzer abgebrochen]":
    "[aborted by the user]",
  "[{0}]{1} · Ausgabe geht mit deiner nächsten Nachricht an das Modell\n\n":
    "[{0}]{1} · output goes to the model with your next message\n\n",
  "abgebrochen":
    "aborted",
  "alle Dateien":
    "all files",
  "alle noch nicht committeten Änderungen anzeigen (Git)":
    "show all uncommitted changes (Git)",
  "an":
    "on",
  "an, wenn das Fenster im Hintergrund ist":
    "on, when the window is in the background",
  "arbeitet":
    "working",
  "auf":
    "show",
  "aus":
    "off",
  "ausgewogen":
    "balanced",
  "bereitet {0} vor":
    "preparing {0}",
  "bisherige KI-Antworten und Tool-Aufrufe":
    "earlier AI answers and tool calls",
  "denkt nach":
    "thinking",
  "dunkel":
    "dark",
  "eigener Befehl":
    "your command",
  "eine andere Adresse":
    "another address",
  "frühere Eingaben":
    "earlier inputs",
  "genau dieser Befehl":
    "exactly this command",
  "gespeicherte Sitzung fortsetzen":
    "continue a saved session",
  "gespeicherte Sitzungen dieses Ordners anzeigen":
    "list saved sessions for this folder",
  "gründlicher":
    "more thorough",
  "hell":
    "light",
  "keine":
    "none",
  "keine Ausgabe":
    "no output",
  "keine Treffer":
    "no matches",
  "kodo ist fertig":
    "kodo is done",
  "kodo-Sitzung":
    "kodo session",
  "leer":
    "empty",
  "maximal, langsam":
    "maximum, slow",
  "neue Sitzung":
    "new session",
  "Verlauf und Bildschirm leeren, neue Sitzung beginnen":
    "clear the conversation and the screen, start a new session",
  "nichts":
    "nothing",
  "oder Feedback tippen":
    "or type feedback",
  "oder eigene Nachricht tippen":
    "or type your own message",
  "ohne Farben":
    "no colors",
  "old_string kommt {0}× vor – mehr Kontext angeben oder replace_all setzen":
    "old_string occurs {0} times – give more context or set replace_all",
  "old_string wurde in der Datei nicht gefunden":
    "old_string was not found in the file",
  "schnell, günstig":
    "fast, cheap",
  "schreibt":
    "writing",
  "wartet auf Antwort":
    "waiting for an answer",
  "weitere Zeile":
    "more line",
  "weitere Zeilen":
    "more lines",
  "zeigen, welche Daten an welchen Dienst gingen":
    "show which data went to which service",
  "zu":
    "hide",
  "{0}\n\nLetzte Commits:\n{1}\n\nDateien:\n{2}\n\nDiff:\n{3}":
    "{0}\n\nRecent commits:\n{1}\n\nFiles:\n{2}\n\nDiff:\n{3}",
  "{0}  ohne Rückfrage: {1} · gesperrt: {2}\n{3}    Sitzungen: {4} · Eingabeverlauf: {5} · Telemetrie: {6}\n":
    "{0}  without asking: {1} · blocked: {2}\n{3}  sessions: {4} · input history: {5} · telemetry: {6}\n",
  "{0} enthält einen API-Key und ist für andere Benutzer zugänglich. Abhilfe: chmod 600 {1}":
    "{0} contains an API key and is accessible to other users. Fix: chmod 600 {1}",
  "{0} in ({1} aus Cache) · {2} out":
    "{0} in ({1} cached) · {2} out",
  "{0} ist durch die Admin-Richtlinie nicht freigegeben. Erlaubt: {1}":
    "{0} is not allowed by the admin policy. Allowed: {1}",
  "{0} ist nicht freigegeben. Erlaubt sind nur die Modelle aus {1}: {2}":
    "{0} is not allowed. Only the models from {1} are allowed: {2}",
  "{0} neu":
    "{0} new",
  "{0} von {1}":
    "{0} of {1}",
  "{0}: \"{1}\" muss eine Liste von Texten sein, z. B. [\"npm test\"].":
    "{0}: \"{1}\" must be a list of texts, e.g. [\"npm test\"].",
  "{0}Kontext {1}{2}":
    "{0}Context {1}{2}",
  "{0}Sitzungen{1}":
    "{0}sessions{1}",
  "{0}Tipp: /init legt eine AGENTS.md für dieses Projekt an{1}":
    "{0}Tip: /init writes an AGENTS.md for this project{1}",
  "{0}dein Coding-Agent im Terminal{1}":
    "{0}your coding agent in the terminal{1}",
  "{0}im Verlauf suchen …{1}":
    "{0}search the conversation …{1}",
  "{0}↑ ↓ wählen und Enter · {1}{2}":
    "{0}↑ ↓ choose and Enter · {1}{2}",
  "{0}○ keine Admin-Freigabeliste{1}":
    "{0}○ no admin allowlist{1}",
  "{0}○ keine Freigabeliste{1}":
    "{0}○ no allowlist{1}",
  "{0}● Admin-Freigabeliste aktiv{1}":
    "{0}● admin allowlist active{1}",
  "{0}● build{1} {2}ändern & ausführen{3}":
    "{0}● build{1} {2}change & run{3}",
  "{0}●{1} Freigabeliste aktiv":
    "{0}●{1} allowlist active",
  "{0}●{1} wartet auf deine Freigabe":
    "{0}●{1} waiting for your approval",
  "Änderung":
    "Change",
  "Änderungen":
    "Changes",
  "Änderungen committen; ohne Text schreibt das Modell die Nachricht":
    "commit changes; without text the model writes the message",
  "ℹ {0} unterstützt Effort „{1}“ nicht – nutze „{2}“.":
    "ℹ {0} does not support effort “{1}” – using “{2}”.",
  "ℹ {0}/{1} unterstützt keinen Effort – wird für diese Sitzung weggelassen.":
    "ℹ {0}/{1} does not support effort – leaving it out for this session.",
  "⏹ abgebrochen\n":
    "⏹ aborted\n",
  "● bereit{0}":
    "● ready{0}",
  "● bereit{0}{1}":
    "● ready{0}{1}",
  "⚠ Alle Tool-Aufrufe werden jetzt ohne Rückfrage ausgeführt.\n":
    "⚠ All tool calls now run without asking.\n",
  "⚠ Darunter mögliche Zugangsdaten: {0}\n":
    "⚠ Including possible credentials: {0}\n",
  "⚠ Nicht angetastet, weil danach noch geändert: {0}\n":
    "⚠ Left alone because edited since then: {0}\n",
  "⚠ {0}: enthält vermutlich Zugangsdaten und geht jetzt an {1}.\n":
    "⚠ {0}: probably contains credentials and is now being sent to {1}.\n",
  "⚠ {0}: nicht angehängt (mögliche Zugangsdaten). Zum Senden selbst mit @ eintippen.\n":
    "⚠ {0}: not attached (possible credentials). To send it, type it yourself with @.\n",
  "✓ Gespeichert: {0}\n":
    "✓ Saved: {0}\n",
  "✓ Verlauf zusammengefasst ({0} → ≈{1} Tokens)\n":
    "✓ Conversation summarized ({0} → ≈{1} tokens)\n",
  "✓ Verlauf zusammengefasst{0}\n":
    "✓ Conversation summarized{0}\n",
  "⟲ Fasse den bisherigen Verlauf zusammen …\n":
    "⟲ Summarizing the conversation so far …\n",
  "Sprache der Oberfläche wechseln (Deutsch, English)": "switch the interface language (Deutsch, English)",
  "Sprache: {0}\n": "Language: {0}\n",
  "Antwort": "Answer",
  "Zusammenfassung": "Summary",
  "Commit-Nachricht": "Commit message",
  "plan (nur lesen)": "plan (read-only)",
  "1 Nachricht": "1 message",
  "{0} Nachrichten": "{0} messages",
  "\n⚠ Maximal {0} Tool-Runden erreicht.\n": "\n⚠ Reached the maximum of {0} tool rounds.\n",
  "Unbekanntes Tool: {0}": "Unknown tool: {0}",
  "Alles zeigen": "Show everything",
  "✓ bestanden": "✓ passed",
  "Effort: {0}\n": "Effort: {0}\n",
  "↶ Wiederhergestellt: {0}\n": "↶ Restored: {0}\n",
  "Vorgemerkt (staged)": "Staged",
  "Nicht vorgemerkt": "Not staged",
  "folgt dem Terminal": "follows the terminal",
  "Admin-Richtlinie aktiv": "Admin policy active",
  "Befehlsregeln": "Command rules",
  "kodo beenden": "quit kodo",
  "Nicht committet.\n": "Not committed.\n",
  "Strg+O": "Ctrl+O",
  "Strg+F": "Ctrl+F",
  "Strg+P / N": "Ctrl+P / N",
  "Strg+C": "Ctrl+C",
  "# {0}\n\n_Sitzung {1} · {2} · {3}_\n\n": "# {0}\n\n_Session {1} · {2} · {3}_\n\n",
  "## Du\n\n{0}\n\n": "## You\n\n{0}\n\n",
  "Dateiinhalt {0}{1}": "File content {0}{1}",
  "Befehlsausgabe: {0}": "Command output: {0}",
  "{0}\n… [{1} Zeichen ausgelassen] …\n{2}": "{0}\n… [{1} characters omitted] …\n{2}",
  "\n… [{0} Zeichen abgeschnitten]": "\n… [{0} characters cut off]",
  "Aufruf": "Usage",
  "Optionen": "Options",
  "Anmeldung": "Sign-in",
  "Unbekannte effort-Stufe: {0}": "Unknown effort level: {0}",
  "Geschrieben: {0}": "Written: {0}",
  "Plan ↔ Build": "plan ↔ build",
  "@datei": "@file",
  "!befehl": "!command",
  "<modell>": "<model>",
  "<stufe>": "<level>",
  "[nachricht]": "[message]",
  "[befehl|off]": "[command|off]",
  "[datei]": "[file]",
  "eigener": "yours",
  "{0} enthält vermutlich Zugangsdaten und wird nicht gelesen": "{0} probably contains credentials and is not read",
  "{0} ist keine Textdatei": "{0} is not a text file",
  "---\nname: {0}\ndescription: Wann soll KODO diesen Skill nutzen? Zum Beispiel: Release vorbereiten, wenn der Benutzer eine neue Version veröffentlichen will.\n---\n\n# {1}\n\n1. Erster Schritt\n2. Zweiter Schritt\n3. Woran man erkennt, dass alles geklappt hat\n": "---\nname: {0}\ndescription: When should KODO use this skill? For example: Prepare a release when the user wants to publish a new version.\n---\n\n# {1}\n\n1. First step\n2. Second step\n3. How to tell that everything worked\n",
  "Skill \"{0}\" gibt es nicht. Vorhanden: {1}": "There is no skill \"{0}\". Available: {1}",
  "Führe diesen Skill jetzt aus.": "Carry out this skill now.",
  "Skills aus ~/.claude/skills und .claude/skills werden jetzt mit geladen. Namen und Beschreibungen gehen ab der nächsten Nachricht an {0}.\n": "Skills from ~/.claude/skills and .claude/skills are now loaded too. Names and descriptions go to {0} from the next message on.\n",
  "Claude-Skills werden nicht mehr geladen.\n": "Claude skills are no longer loaded.\n",
  "Name fehlt oder ist ungültig. Erlaubt sind Kleinbuchstaben, Ziffern und Bindestriche, z. B. /skills new release\n": "Name missing or invalid. Use lowercase letters, digits and hyphens, e.g. /skills new release\n",
  "✓ Angelegt: {0}\n": "✓ Created: {0}\n",
  "Trag dort Beschreibung und Schritte ein. KODO erkennt an der Beschreibung, wann der Skill passt.\n": "Fill in the description and the steps. KODO uses the description to tell when the skill fits.\n",
  "Den Skill \"{0}\" gibt es schon.\n": "The skill \"{0}\" already exists.\n",
  "Noch keine Skills. Mit /skills new <name> legst du einen im Projekt an.\n": "No skills yet. Create one in the project with /skills new <name>.\n",
  "nur mit /{0}": "only with /{0}",
  "nur automatisch": "only automatic",
  "\nKODO lädt passende Skills selbst; mit /name startest du einen direkt.\n": "\nKODO loads fitting skills by itself; start one directly with /name.\n",
  "Skills anzeigen oder anlegen (Anleitungen, die KODO bei Bedarf lädt)": "list or create skills (instructions KODO loads when needed)",
  "neuen Skill im Projekt anlegen: new <name>": "create a new skill in the project: new <name>",
  "auch Skills von Claude Code laden": "also load skills from Claude Code",
  "Skills von Claude Code nicht laden": "do not load skills from Claude Code",
  "Skill-Liste": "skill list",
  "[Einfügung {0}: {1} Zeilen]": "[Paste {0}: {1} lines]",
  "[Einfügung {0}: {1} Zeichen]": "[Paste {0}: {1} characters]",
  "abbrechen": "abort",
  "Esc bricht ab": "Esc aborts",
  "Nochmal Strg+C beendet kodo": "Ctrl+C again quits kodo",
  " – die Unterhaltung wird nicht gespeichert": " – the conversation is not saved",
  "\n⏹ abgebrochen – die Antwort ist unvollständig\n": "\n⏹ aborted – the answer is incomplete\n",
  "Die Verbindung brach mitten in der Antwort ab.": "The connection broke off in the middle of the answer.",
  "⚠ Die Verbindung endete vorzeitig, die Antwort ist vielleicht unvollständig.": "⚠ The connection ended early, the answer may be incomplete.",
  " inkl. {0}": " incl. {0}",
  "nur lesen": "read-only",
  "{0} · freigegeben": "{0} · allowed",
  "{0} hat die Anfrage mit Bild abgelehnt. Vermutlich versteht {1} keine Bilder. Das Bild wurde aus der Unterhaltung entfernt. ({2})": "{0} rejected the request with the picture. {1} probably does not understand images. The picture was removed from the conversation. ({2})",
  "Plan umsetzen?": "Carry out the plan?",
  "Ja, umsetzen": "Yes, go ahead",
  "Ja, und Dateiänderungen nicht einzeln abfragen": "Yes, and do not ask for each file change",
  "Nein, weiter planen": "No, keep planning",
  "oder schreiben, was anders werden soll": "or type what should be different",
  "Frage von kodo": "Question from kodo",
  "oder eigene Antwort tippen": "or type your own answer",
  "Antwort tippen": "type your answer",
  "🖼 {0}\n": "🖼 {0}\n",
  "den Plan umsetzen (wechselt in den Build-Modus)": "carry out the plan (switches to build mode)",
  "/go setzt einen Plan um: erst mit Tab in den Plan-Modus wechseln und planen lassen.\n": "/go carries out a plan: first switch to plan mode with Tab and let kodo plan.\n",
  "Setze den Plan jetzt um.": "Carry out the plan now.",
  "zu einer früheren Nachricht zurück und sie ändern (auch: Esc Esc)": "go back to an earlier message and change it (also: Esc Esc)",
  "Anbieter, API-Key und Modell einrichten": "set up provider, API key and model",
  "letzte Antwort oder einen Code-Block daraus kopieren": "copy the last answer or a code block from it",
  "der letzte Code-Block": "the last code block",
  "Die letzte Antwort enthält keinen Code-Block.\n": "The last answer has no code block.\n",
  "Noch keine Nachricht, zu der du zurück könntest.\n": "No message to go back to yet.\n",
  "  (danach Dateien geändert)": "  (files changed since)",
  "Zu welcher Nachricht zurück?": "Go back to which message?",
  "Nichts geändert.\n": "Nothing changed.\n",
  "Was zurücksetzen?": "What should be reset?",
  "Nur die Unterhaltung, Dateien bleiben": "Only the conversation, files stay",
  "Unterhaltung und Dateiänderungen seitdem": "Conversation and file changes since then",
  "Strg+G": "Ctrl+G",
  "Strg+V": "Ctrl+V",
  "Bild": "Picture",
  "Deine Antwort auf eine Frage": "Your answer to a question",
  "Deine Antwort zum Plan": "Your answer to the plan",
  "{0} ist kein lesbares Bild (PNG, JPEG, GIF oder WebP).": "{0} is not a readable picture (PNG, JPEG, GIF or WebP).",
  "{0} ist zu groß ({1} MB, höchstens 5 MB).": "{0} is too large ({1} MB, 5 MB at most).",
  "Noch kein Modell eingerichtet. Starte in einem Terminal: kodo setup": "No model set up yet. Run in a terminal: kodo setup",
  "Noch kein Modell eingerichtet. /setup führt dich durch die Einrichtung.": "No model set up yet. /setup guides you through it.",
  "Das ist keine gültige Adresse.": "That is not a valid address.",
  "Die Adresse darf keine Zugangsdaten enthalten.": "The address must not contain credentials.",
  "Die Einrichtung braucht ein Terminal.": "Setup needs a terminal.",
  "oder Nummer tippen": "or type a number",
  "Bitte mit ↑ ↓ wählen oder eine Nummer von 1 bis {0} tippen.\n":
    "Please choose with ↑ ↓ or type a number from 1 to {0}.\n",
  "Einrichtung abgebrochen, nichts gespeichert.\n": "Setup cancelled, nothing saved.\n",
  "einfügen (wird verdeckt) oder env:NAME für eine Umgebungsvariable": "paste it (stays hidden) or env:NAME for an environment variable",
  "Einrichtung": "Setup",
  "Welcher Anbieter?": "Which provider?",
  "Dein Admin hat {0} ({1}) freigegeben. Es fehlt nur dein API-Key.\n": "Your admin has allowed {0} ({1}). Only your API key is missing.\n",
  "API-Key für {0}": "API key for {0}",
  "✖ Der Server hat den Key abgelehnt. Nichts gespeichert.\n": "✖ The server rejected the key. Nothing saved.\n",
  "Womit soll kodo arbeiten?": "What should kodo work with?",
  "Firmen-Server oder anderer OpenAI-kompatibler Server": "Company server or another OpenAI-compatible server",
  "Ollama auf diesem Rechner": "Ollama on this computer",
  "Name, z. B. Firmen-KI": "Name, e.g. Company AI",
  "frei wählbar, nur zur Anzeige": "anything you like, only for display",
  "Adresse des Servers": "Address of the server",
  "z. B. https://ki.example.com/v1": "e.g. https://ai.example.com/v1",
  "⚠ http ist unverschlüsselt: Key, Prompts und Code wären im Netz lesbar.\n": "⚠ http is not encrypted: key, prompts and code could be read on the network.\n",
  "Trotzdem verwenden?": "Use it anyway?",
  "Nein, andere Adresse": "No, another address",
  "Ja, ich weiß, was ich tue": "Yes, I know what I am doing",
  "✖ Die Variable {0} ist nicht gesetzt.\n": "✖ The variable {0} is not set.\n",
  "Frage {0} nach den Modellen …\n": "Asking {0} for its models …\n",
  "✖ Der Server hat den Key abgelehnt ({0}).\n": "✖ The server rejected the key ({0}).\n",
  "✖ Keine Verbindung zu {0} ({1}).\n": "✖ No connection to {0} ({1}).\n",
  "Läuft Ollama? Starte es mit: ollama serve\n": "Is Ollama running? Start it with: ollama serve\n",
  "Welches Modell? ({0})": "Which model? ({0})",
  "tippen zum Filtern": "type to filter",
  "Der Server verrät seine Modelle nicht.\n": "The server does not list its models.\n",
  "Name des Modells": "Name of the model",
  "genau so, wie der Server es nennt": "exactly as the server calls it",
  "Teste {0} mit einer kurzen Anfrage (ohne deine Daten) …\n": "Testing {0} with a short request (none of your data) …\n",
  "Trotzdem speichern?": "Save anyway?",
  "Nein, abbrechen": "No, cancel",
  "Ja, trotzdem speichern": "Yes, save anyway",
  "✓ {0} antwortet.\n": "✓ {0} answers.\n",
  "{0} unterstützt offenbar keine Tools; damit kann kodo weder Dateien lesen noch ändern. ({1})": "{0} does not seem to support tools; without them kodo can neither read nor change files. ({1})",
  "✓ Fertig: {0} · {1}. Gespeichert in ~/.kodo/config.json (nur für dich lesbar).\n": "✓ Done: {0} · {1}. Saved in ~/.kodo/config.json (readable only by you).\n",
  "Weitere Modelle: /setup erneut ausführen. Wechseln: /model\n": "More models: run /setup again. Switch: /model\n",
  "{0} ist keine Textdatei ({1} Bytes). Bilder kann der Benutzer mit @ anhängen.": "{0} is not a text file ({1} bytes). The user can attach pictures with @.",
  "\n✖ Der Editor \"{0}\" ließ sich nicht starten oder wurde mit Fehler beendet. Festlegen mit: export EDITOR=…\n": "\n✖ The editor \"{0}\" could not be started or ended with an error. Set one with: export EDITOR=…\n",
  "In der Zwischenablage ist kein Bild": "There is no picture in the clipboard",
  "An Bilder in der Zwischenablage kommt kodo hier nicht heran · /doctor":
    "kodo cannot reach pictures in the clipboard here · /doctor",
  "[Bild {0}: {1}]": "[Picture {0}: {1}]",
  "Nochmal Esc: frühere Nachricht ändern": "Esc again: change an earlier message",
  "Aufgaben": "Tasks",
  " FRAGE ": " QUESTION ",
  " EINGABE ": " INPUT ",
  "wartet auf deine Antwort": "waiting for your answer",
  "Plan passt? /go setzt ihn um": "Happy with the plan? /go carries it out",
  "AUFGABEN": "TASKS",
  "\nMit {0} formatiert.": "\nFormatted with {0}.",
  " Viele Zeilen sehen jetzt anders aus: Lies die Datei neu, bevor du sie weiter bearbeitest.": " Many lines look different now: read the file again before you edit it further.",
  " In der Datei steht jetzt:": " The file now says:",
  "Läuft noch": "Still running",
  "[Zwischenfrage: Antworte kurz und direkt mit dem, was du schon weißt. Rufe keine Tools auf und arbeite nicht an der Aufgabe weiter.]": "[Side question: Answer briefly and directly from what you already know. Do not call any tools and do not continue working on the task.]",
  "Das Modell wollte dafür erst Dateien lesen. Stell die Frage als normale Nachricht.": "The model wanted to read files first. Ask this as a normal message.",
  "[Hinweis von kodo: Der Benutzer hat mit /redo diese Dateiänderungen wiederhergestellt: {0}.]": "[Note from kodo: The user restored these file changes with /redo: {0}.]",
  "Formatierer {0} ausführen?": "Run formatter {0}?",
  "{0} für alle Dateien": "{0} for all files",
  "    {0} bleibt für diese Sitzung aus.\n": "    {0} stays off for this session.\n",
  "    {0} folgt bisher nicht {1} und wird deshalb nicht umformatiert.\n": "    {0} does not follow {1} so far, so it is not reformatted.\n",
  "\n{0} konnte die Datei nicht formatieren:\n{1}": "\n{0} could not format the file:\n{1}",
  "    ✧ mit {0} formatiert\n": "    ✧ formatted with {0}\n",
  "Zwischenfrage": "Side question",
  "Datei {0}, Zeile {1}": "File {0}, line {1}",
  "{0}: \"formatters\" muss Dateimuster und Befehle enthalten, z. B. {\"*.sql\": \"sqlfluff fix $FILE\"}.": "{0}: \"formatters\" must contain file patterns and commands, e.g. {\"*.sql\": \"sqlfluff fix $FILE\"}.",
  "<frage>": "<question>",
  "Zwischenfrage, die nicht in der Unterhaltung landet (auch während kodo arbeitet)": "side question that stays out of the conversation (also while kodo works)",
  "Beispiel: /btw Warum ist der Test vorhin fehlgeschlagen?\n": "Example: /btw Why did the test fail earlier?\n",
  "das letzte /undo wieder rückgängig machen": "take back the latest /undo",
  "Es gibt kein /undo, das sich zurücknehmen lässt.\n": "There is no /undo to take back.\n",
  "↷ Änderungen wieder da: {0}\n": "↷ Changes are back: {0}\n",
  "geänderte Dateien mit dem Formatierer des Projekts formatieren (Prettier, Ruff …)": "format changed files with the project's formatter (Prettier, Ruff …)",
  "Formatierer: an. Unterstützt werden Biome, Prettier, Ruff, Black, gofmt, rustfmt und clang-format, wenn das Projekt sie nutzt.\n": "Formatter: on. Supported: Biome, Prettier, Ruff, Black, gofmt, rustfmt and clang-format, if the project uses them.\n",
  "Formatierer: nur deine eigenen.\n": "Formatter: only your own.\n",
  "Formatierer: aus. Einschalten mit /format on\n": "Formatter: off. Turn on with /format on\n",
  "Eigene: {0}\n": "Your own: {0}\n",
  "eingreifen: kodo liest deine Nachricht nach dem laufenden Schritt": "step in: kodo reads your message after the current step",
  "Esc schließt": "Esc closes",
  "durchsucht das Projekt und beantwortet eine Frage dazu": "searches the project and answers a question about it",
  "prüft Änderungen auf Fehler, Sicherheitslücken und fehlende Tests": "checks changes for bugs, security holes and missing tests",
  "eingebaut": "built in",
  "---\ndescription: Wann soll kodo diesen Agenten einsetzen? Zum Beispiel: Prüft Änderungen auf Sicherheitslücken.\n---\n\nWorauf soll der Agent achten, und wie soll sein Bericht aussehen? Er kann nur lesen und suchen.\n": "---\ndescription: When should kodo use this agent? For example: Checks changes for security holes.\n---\n\nWhat should the agent look for, and what should its report look like? It can only read and search.\n",
  "Das Modell hat diese Anfrage abgelehnt.": "The model declined this request.",
  "Der Agent hat keinen Bericht geliefert.": "The agent returned no report.",
  "Sub-Agenten anzeigen oder anlegen (Helfer, die suchen und prüfen, aber nichts ändern)": "show or create sub-agents (helpers that search and review but change nothing)",
  "neuen Agenten im Projekt anlegen: new <name>": "create a new agent in the project: new <name>",
  "keine Sub-Agenten einsetzen": "use no sub-agents",
  "Name fehlt oder ist ungültig. Erlaubt sind Kleinbuchstaben, Ziffern und Bindestriche, z. B. /agents new security\n": "Name missing or invalid. Allowed are lowercase letters, digits and hyphens, e.g. /agents new security\n",
  "Trag dort Beschreibung und Anleitung ein. Mit \"model: …\" im Kopf nutzt er ein anderes Modell desselben Anbieters.\n": "Fill in description and instructions there. With \"model: …\" in the header it uses another model of the same provider.\n",
  "Den Agenten \"{0}\" gibt es schon.\n": "The agent \"{0}\" already exists.\n",
  "Sub-Agenten: aus. Einschalten mit /agents on\n": "Sub-agents: off. Turn on with /agents on\n",
  "\nkodo setzt sie bei Bedarf selbst ein, oder du sagst es, z. B. \"Lass review meine Änderungen prüfen\". Sie lesen nur und kosten eigene Tokens.\n": "\nkodo uses them when it helps, or you ask for it, e.g. \"Let review check my changes\". They only read and use tokens of their own.\n",
  "Kein Git-Projekt.": "Not a Git project.",
  "Bericht von Agent {0}": "Report from agent {0}",
  "Git-Diff der offenen Änderungen": "Git diff of the uncommitted changes",
  "Auftrag des Modells an den Agenten": "Task from the model for the agent",
  "Auftrag": "Task",
  "Bericht: {0}": "Report: {0}",
  "{0} Anfragen": "{0} requests",
  "1 Agent arbeitet": "1 agent working",
  "{0} Agenten arbeiten": "{0} agents working",
  "Den Agenten \"{0}\" gibt es nicht. Vorhanden: {1}": "There is no agent \"{0}\". Available: {1}",
  "Der Agent \"{0}\" will das Modell \"{1}\" nutzen, das bei {2} nicht freigegeben ist. Es wird kein anderes Modell genommen.": "The agent \"{0}\" wants the model \"{1}\", which is not allowed at {2}. No other model is used instead.",
  "[thema|befehl]": "[topic|command]",
  "Übersicht; mit Thema oder Befehl: Einzelheiten": "overview; with a topic or command: details",
  "alles": "all",
  "alle Befehle und Tasten mit Beschreibung": "all commands and keys with descriptions",
  "alle Befehle und Tasten": "all commands and keys",
  "unterhaltung": "conversation",
  "neu anfangen, zurückgehen, nachfragen": "start over, go back, ask",
  "arbeiten": "work",
  "planen, umsetzen, Freigaben": "plan, build, approvals",
  "änderungen": "changes",
  "ansehen, zurücknehmen, prüfen, committen": "view, undo, check, commit",
  "modell": "model",
  "Anbieter, Modell, Denktiefe, Kosten": "provider, model, thinking effort, cost",
  "erweitern": "extend",
  "datenschutz": "privacy",
  "was wohin geht und was erlaubt ist": "what goes where and what is allowed",
  "oberfläche": "display",
  "Farben, Sprache, Signal": "colors, language, signal",
  "tasten": "keys",
  "Tastenkürzel und Eingabe": "shortcuts and input",
  "Datei anhängen; @datei#20-45 schickt nur diese Zeilen": "attach a file; @file#20-45 sends only these lines",
  "Shell-Befehl ausführen; die Ausgabe geht mit der nächsten Nachricht ans Modell": "run a shell command; its output goes to the model with the next message",
  "bei leerer Zeile: Plan/Build wechseln": "on an empty line: switch plan/build",
  "laufende Antwort abbrechen": "abort the current answer",
  "zu einer früheren Nachricht zurück und sie ändern": "go back to an earlier message and change it",
  "abbrechen; bei leerer Zeile zweimal: beenden": "abort; twice on an empty line: quit",
  "Strg+J": "Ctrl+J",
  "neue Zeile": "new line",
  "im Menü auswählen, sonst frühere Eingaben": "choose in the menu, otherwise earlier inputs",
  "im Verlauf scrollen": "scroll the conversation",
  "Tool-Ausgaben und Datenfluss auf- und zuklappen": "expand and collapse tool output and data flow",
  "im Verlauf suchen": "search the conversation",
  "zur vorigen / nächsten eigenen Nachricht": "to your previous / next message",
  "Nachricht im eigenen Editor schreiben ($EDITOR)": "write the message in your own editor ($EDITOR)",
  "Bild aus der Zwischenablage anhängen; Bilddateien lassen sich ins Fenster ziehen": "attach a picture from the clipboard; picture files can be dragged into the window",
  "Strg+L": "Ctrl+L",
  "Bildschirm neu zeichnen": "redraw the screen",
  "Tab Modus": "Tab mode",
  "Esc abbrechen": "Esc abort",
  "Esc Esc zurück": "Esc Esc go back",
  "Strg+O Details": "Ctrl+O details",
  "Strg+F suchen": "Ctrl+F search",
  "Mehr dazu: /help {0} · /help btw · /help-all": "More: /help {0} · /help btw · /help-all",
  "Kein Thema und kein Befehl: {0}. Übersicht: /help\n": "No such topic or command: {0}. Overview: /help\n",
  "\n  Auch: {0}\n": "\n  Also: {0}\n",
  "Zwischenablage nicht verfügbar": "Clipboard not available",
  "{0} Zeilen kopiert": "{0} lines copied",
  "Kopiert": "Copied",
  "Maus": "Mouse",
  "Text markieren kopiert ihn; Doppelklick: Wort, Dreifachklick: Zeile": "marking text copies it; double click: word, triple click: line",
  "Dieser Ordner bringt eigene Git-Filter mit. kodo führt sie nicht aus und kann deshalb nicht committen.": "This folder brings its own Git filters. kodo does not run them and therefore cannot commit.",
  "⚠ Dieser Ordner bringt eigene Git-Filter mit ({0}). Das sind Programme, die kodo nicht ausführt. Wenn du dem Ordner vertraust, committe selbst mit git.\n": "⚠ This folder brings its own Git filters ({0}). These are programs, and kodo does not run them. If you trust the folder, commit yourself with git.\n",
  "⚠ Beim Commit starten Programme dieses Projekts: {0}\n": "⚠ The commit starts programs of this project: {0}\n",
  "KODO {0} ist verfügbar, du hast {1}. {2}": "KODO {0} is available, you have {1}. {2}",
  "Alles in Ordnung.": "Everything is fine.",
  "Admin-Freigabeliste aktiv: {0}": "Admin allowlist active: {0}",
  "Keine Admin-Freigabeliste (nicht nötig, aber für Firmen empfohlen)": "No admin allowlist (not required, but recommended for companies)",
  "Einstellungen: {0}": "Settings: {0}",
  "Keine Einstellungen in {0}": "No settings in {0}",
  "Anlegen mit: kodo setup": "Create them with: kodo setup",
  "Kein Modell eingerichtet": "No model set up",
  "Einrichten mit: kodo setup": "Set one up with: kodo setup",
  "Modell antwortet nach {0} s: {1}": "Model answers after {0} s: {1}",
  "Modell antwortet nicht: {0}": "Model does not answer: {0}",
  "Mögliche Ursachen: VPN oder Netzwerk, falscher Key, falscher Modellname": "Possible causes: VPN or network, wrong key, wrong model name",
  "Neu einrichten mit: kodo setup": "Set up again with: kodo setup",
  "Git fehlt": "Git is missing",
  "Ohne Git gibt es kein /diff und /commit, und /undo erfasst keine Befehle.": "Without Git there is no /diff and /commit, and /undo does not cover commands.",
  "Git-Projekt: {0}": "Git project: {0}",
  "Kein Git-Projekt: {0}": "Not a Git project: {0}",
  "Zwischenablage über das Terminal": "Clipboard through the terminal",
  "Dein Terminal muss das erlauben (OSC 52), in tmux mit: set -s set-clipboard on":
    "Your terminal has to allow it (OSC 52), in tmux with: set -s set-clipboard on",
  "Zwischenablage": "Clipboard",
  "Kopieren geht nur, wenn dein Terminal es übernimmt: {0} fehlt":
    "Copying only works if your terminal takes it over: {0} is missing",
  "Installieren, z. B. mit: sudo apt install {0}": "Install it, e.g. with: sudo apt install {0}",
  "Git weigert sich, weil der Ordner einem anderen Benutzer gehört: {0}":
    "Git refuses because the folder belongs to another user: {0}",
  "Wenn du ihm vertraust: git config --global --add safe.directory \"{0}\"":
    "If you trust it: git config --global --add safe.directory \"{0}\"",
  "Fenster ist schmal: {0}×{1}": "Window is narrow: {0}×{1}",
  "Ab {0} Spalten passt alles gut.": "From {0} columns on everything fits well.",
  "Fenster: {0}×{1}": "Window: {0}×{1}",
  "fester Testtext, keine Daten von dir": "fixed test text, none of your data",
  "\"latestVersion\" muss ein Text sein, z. B. \"0.9.0\"": "\"latestVersion\" must be a text, e.g. \"0.9.0\"",
  "\"updateInfo\" muss ein Text sein": "\"updateInfo\" must be a text",
  "Immer: {0}": "Always: {0}",
  "Dauerhaft: {0} (auch nach einem Neustart)": "For good: {0} (also after a restart)",
  "    ✓ Gemerkt in ~/.kodo/config.json: {0}\n": "    ✓ Saved in ~/.kodo/config.json: {0}\n",
  "    ⚠ Gilt nur für diese Sitzung, Speichern ging nicht: {0}\n": "    ⚠ Only for this session, saving failed: {0}\n",
  "prüfen, ob alles funktioniert: Server, Key, Modell, Git": "check that everything works: server, key, model, Git",
  "Die Antwort hat nur {0}.\n": "The answer has only {0}.\n",
  "Code-Block": "code block",
  "Code-Blöcke": "code blocks",
  "✓ Kopiert ({0}).": "✓ Copied ({0}).",
  "über das Terminal · kommt nichts an: /doctor": "through the terminal · nothing arrives? /doctor",
  "alles ohne Rückfrage ausführen": "run everything without asking",
  "wieder bei allem nachfragen, auch wo du „Immer“ gewählt hast": "ask about everything again, also where you chose \"always\"",
  "Zurückgenommen: {0}\n": "Taken back: {0}\n",
  "Seitenleiste mit Schritten und geänderten Dateien (auch: Strg+B)": "sidebar with steps and changed files (also: Ctrl+B)",
  "in breiten Fenstern, sonst sobald ein Auftrag läuft": "in wide windows, otherwise as soon as a job is running",
  "immer, wenn das Fenster breit genug ist": "whenever the window is wide enough",
  "nie; Schritte stehen dann über dem Eingabefeld": "never; steps are shown above the input box then",
  "automatisch": "automatic",
  "Seitenleiste: {0}\n": "Sidebar: {0}\n",
  "Es gibt sie nur in der Vollbild-Ansicht.\n": "It only exists in the full-screen view.\n",
  "{0} außerhalb dieses Projektordners. Bitte im Hauptordner des Repositorys committen.\n": "{0} outside this project folder. Please commit from the main folder of the repository.\n",
  "vorgemerkte Datei liegt": "staged file is",
  "vorgemerkte Dateien liegen": "staged files are",
  "Strg+B": "Ctrl+B",
  "Seitenleiste ein- und ausblenden": "show and hide the sidebar",
  "Aufgabenliste": "task list",
  "Rückmeldung zu {0}": "result for {0}",
  "Bestätigung der Aufgabenliste": "confirmation of the task list",
  "{0}: So kann kodo nicht arbeiten.": "{0}: kodo cannot work like this.",
  "Problem": "problem",
  "Probleme": "problems",
  "kodo ist einsatzbereit. {0} oben.": "kodo is ready. {0} above.",
  "Hinweis steht": "note is",
  "Hinweise stehen": "notes are",
  "{0} (die Datei hat {1})": "{0} (the file has {1})",
  "Bearbeitet: {0} ({1})": "Edited: {0} ({1})",
  "Ersetzung": "replacement",
  "Ersetzungen": "replacements",
  "\n[{0} mit möglichen Geheimnissen nicht durchsucht]": "\n[{0} with possible secrets not searched]",
  "geschützte Datei": "protected file",
  "geschützte Dateien": "protected files",
  "\n↶ {0} zurück im Eingabefeld\n": "\n↶ {0} back in the input box\n",
  "wartende Nachricht": "waiting message",
  "wartende Nachrichten": "waiting messages",
  "Seitenleiste aus · ⌃B zeigt sie wieder": "Sidebar off · ⌃B brings it back",
  "Die Seitenleiste braucht mindestens {0} Spalten, das Fenster hat {1}": "The sidebar needs at least {0} columns, the window has {1}",
  "schreibt die Aufgabenliste": "writing the task list",
  "schreibt den Plan": "writing the plan",
  "formuliert eine Frage": "writing a question",
  "Dateien": "files",
  "Datei": "file",
  "Suche": "search",
  "Suchen": "searches",
  "Analyse": "Analysis",
  "Umsetzung": "Changes",
  "nicht aktuell": "out of date",
  "noch keine": "none yet",
  "GEÄNDERT": "CHANGED",
  "… {0} weitere": "… {0} more",
  "⚠ ohne Rückfrage · /yolo": "⚠ without asking · /yolo",
  "ohne Rückfrage: {0}": "without asking: {0}",
  "{0}gespeichert: {1}{2}": "{0}stored: {1}{2}",
  "gesendet: {0}": "sent: {0}",
  "Anfrage": "request",
  "Anfragen": "requests",
  "{0} erledigt": "{0} done",
  "{0} weitere": "{0} more",
  "FORTSCHRITT": "PROGRESS",
  "⌃B zeigt alle rechts": "⌃B shows all on the right",
  " BUILD · OHNE RÜCKFRAGE ": " BUILD · AUTO-APPROVE ",
  "↑ {0} · Esc springt nach unten": "↑ {0} · Esc jumps to the end",
  "Nachricht wartet": "message waiting",
  "Nachrichten warten": "messages waiting",
  "Kommentar": "comment",
  "Kommentare": "comments",
  "[ticket|suche]": "[ticket|search]",
  "Tickets aus YouTrack auswählen, suchen, einrichten": "choose tickets from YouTrack, search, set up",
  "Abfrage": "Query",
  " Falls der Server kein https kann: Adresse mit http:// davor eingeben.": " If the server has no https: enter the address with http:// in front.",
  "Adresse oder Token ändern": "change address or token",
  "Adresse und Token eintragen": "enter address and token",
  "keine Tickets mehr lesen": "no longer read tickets",
  "Tickets wieder lesen": "read tickets again",
  "(nur lesen)": "(read-only)",
  "    Adresse:  {0}": "    Address:  {0}",
  "    Projekte: {0}": "    Projects: {0}",
  "alle, die der Nutzer sehen darf": "all the user may see",
  "  YouTrack ist nicht freigegeben.\n": "  YouTrack is not allowed.\n",
  "  Sub-Agenten sind nicht freigegeben.\n": "  Sub-agents are not allowed.\n",
  "  Sub-Agenten darf jeder für sich einschalten.\n": "  Everyone may turn on sub-agents for themselves.\n",
  "Sub-Agenten sind durch die Admin-Richtlinie abgeschaltet.": "Sub-agents are turned off by the admin policy.",
  "Liest auch": "Also reads",
  "liest auch: YouTrack": "also reads: YouTrack",
  "kodo kann wieder Tickets lesen.\n": "kodo can read tickets again.\n",
  "kodo liest keine Tickets mehr. Wieder einschalten mit /youtrack on\n": "kodo no longer reads tickets. Turn it on again with /youtrack on\n",
  "YouTrack ist ausgeschaltet. Einschalten mit /youtrack on\n": "YouTrack is turned off. Turn it on with /youtrack on\n",
  "Lies {0} aus YouTrack mit allen Kommentaren. Sag kurz, worum es geht, was besprochen und entschieden wurde und was noch zu tun ist. Ändere noch nichts.": "Read {0} from YouTrack with all comments. Say briefly what it is about, what was discussed and decided, and what is left to do. Do not change anything yet.",
  "Keine Tickets gefunden.\n": "No tickets found.\n",
  "Keine offenen Tickets, die dir zugewiesen sind. Suchen: /youtrack <text>\n": "No open tickets assigned to you. Search: /youtrack <text>\n",
  "Welches Ticket?": "Which ticket?",
  "Deine offenen Tickets": "Your open tickets",
  "tippen zum Filtern, Esc bricht ab": "type to filter, Esc cancels",
  "YouTrack, Skills, Sub-Agenten, eigene Befehle": "YouTrack, skills, sub-agents, your own commands",
  "YouTrack-Einstellungen aus {0} werden ignoriert – sie dürfen nur in {1} stehen.": "YouTrack settings in {0} are ignored – they may only be in {1}.",
  "{0}: \"youtrack\" braucht eine Adresse und einen Token, z. B. {\"url\": \"https://youtrack.example.com\", \"token\": \"{env:YOUTRACK_TOKEN}\"}.": "{0}: \"youtrack\" needs an address and a token, e.g. {\"url\": \"https://youtrack.example.com\", \"token\": \"{env:YOUTRACK_TOKEN}\"}.",
  "{0} erwartet den Key in der Umgebungsvariable {1}, die ist aber nicht gesetzt: export {2}=…": "{0} expects its key in the environment variable {1}, which is not set: export {2}=…",
  "YouTrack-Ticket {0}": "YouTrack ticket {0}",
  "YouTrack-Suche: {0}": "YouTrack search: {0}",
  "YouTrack: ausgeschaltet, einschalten mit /youtrack on": "YouTrack: turned off, turn it on with /youtrack on",
  "YouTrack: {0}, angemeldet als {1}": "YouTrack: {0}, signed in as {1}",
  "YouTrack erkennt den Token nicht: {0}": "YouTrack does not recognize the token: {0}",
  "Neu eintragen mit: /youtrack setup": "Enter it again with: /youtrack setup",
  "YouTrack: {0}": "YouTrack: {0}",
  "{0}: \"{1}\" fehlt": "{0}: \"{1}\" is missing",
  "{0}: \"{1}\" ist keine gültige Adresse": "{0}: \"{1}\" is not a valid address",
  "{0}: nur https-Adressen sind erlaubt": "{0}: only https addresses are allowed",
  "youtrack: \"projects\" muss eine Liste von Projekt-Kürzeln sein, z. B. [\"ABC\"]": "youtrack: \"projects\" must be a list of project keys, e.g. [\"ABC\"]",
  "Dieser Link gehört nicht zu {0}: {1}": "This link does not belong to {0}: {1}",
  "\"{0}\" ist keine Ticket-Nummer. Erwartet wird z. B. ABC-123, für Artikel ABC-A-12, oder ein Link.": "\"{0}\" is not a ticket ID. Expected is e.g. ABC-123, ABC-A-12 for articles, or a link.",
  "YouTrack ist nicht eingerichtet. Der Benutzer kann das mit /youtrack tun.": "YouTrack is not set up. The user can do that with /youtrack.",
  " · Kommentare ab {0}": " · comments from {0}",
  "Suche: {0}": "search: {0}",
  "YouTrack einrichten": "Set up YouTrack",
  "kodo kann danach Tickets, Kommentare und Artikel lesen. Ändern kann es dort nichts.\n": "After this, kodo can read tickets, comments and articles. It cannot change anything there.\n",
  "Dein Admin hat YouTrack nicht freigegeben. Er kann es in der Richtlinie eintragen.\n": "Your admin has not allowed YouTrack. They can add it to the policy.\n",
  "Dein Admin hat {0} freigegeben. Es fehlt nur dein Token.\n": "Your admin has allowed {0}. Only your token is missing.\n",
  "Adresse von YouTrack": "Address of YouTrack",
  "z. B. https://youtrack.example.com, ein Link zu einem Ticket geht auch": "e.g. https://youtrack.example.com, a link to a ticket works as well",
  "⚠ http ist unverschlüsselt: Token und Tickets wären im Netz lesbar.\n": "⚠ http is not encrypted: token and tickets could be read on the network.\n",
  "Token anlegen: in YouTrack auf dein Bild klicken → Profil → Account Security → New token. Als Service reicht „YouTrack“.\n": "Create a token: in YouTrack, click your picture → Profile → Account Security → New token. The service “YouTrack” is enough.\n",
  "Dein YouTrack-Token": "Your YouTrack token",
  "✓ Fertig: angemeldet als {0}. Gespeichert in ~/.kodo/config.json (nur für dich lesbar).\n": "✓ Done: signed in as {0}. Saved in ~/.kodo/config.json (readable only by you).\n",
  "Ausprobieren: „Lies ABC-123 und setze es um“. /youtrack zeigt deine offenen Tickets.\n": "Try it: “Read ABC-123 and implement it”. /youtrack shows your open tickets.\n",
  "Frage {0} …\n": "Asking {0} …\n",
  "YouTrack erkennt den Token nicht.": "YouTrack does not recognize the token.",
  "YouTrack lehnt den Token ab.": "YouTrack rejects the token.",
  "YouTrack ist in der Admin-Richtlinie nicht freigegeben.": "YouTrack is not allowed by the admin policy.",
  "YouTrack: Es fehlt noch dein Token. Einrichten mit /youtrack": "YouTrack: your token is still missing. Set it up with /youtrack",
  "Anmeldung prüfen": "check sign-in",
  "Kommentare zu {0}": "comments on {0}",
  "Das Projekt {0} ist für kodo nicht freigegeben (erlaubt: {1}).": "The project {0} is not allowed for kodo (allowed: {1}).",
  "YouTrack ist nicht erreichbar ({0}: {1}). VPN oder Netzwerk prüfen.": "YouTrack cannot be reached ({0}: {1}). Check VPN or network.",
  "YouTrack lehnt den Token ab. Neuen eintragen mit: /youtrack setup": "YouTrack rejects the token. Enter a new one with: /youtrack setup",
  "YouTrack erlaubt dir den Zugriff nicht: {0}": "YouTrack does not give you access: {0}",
  "{0}: gibt es nicht, oder du darfst es nicht sehen.": "{0}: does not exist, or you may not see it.",
  "YouTrack meldet einen Fehler (HTTP {0}): {1}": "YouTrack reports an error (HTTP {0}): {1}",
  "Unter {0} antwortet kein YouTrack (HTTP {1}).": "There is no YouTrack at {0} (HTTP {1}).",
  "YouTrack unter {0} ist nicht freigegeben. Die Anfrage wurde nicht gesendet.": "YouTrack at {0} is not allowed. The request was not sent.",
  "YouTrack: {0} lesen?": "YouTrack: read {0}?",
  "YouTrack durchsuchen?": "Search YouTrack?",
  "alle Tickets": "all tickets",
  "    Der Inhalt geht an {0}.\n": "    The content goes to {0}.\n",
  "YouTrack-Adresse aus ~/.kodo/config.json wird ignoriert – es gilt {0} aus der Admin-Richtlinie.": "The YouTrack address in ~/.kodo/config.json is ignored – {0} from the admin policy applies.",
  "Die Verbindung zu {0} bricht immer wieder ab ({1}). Die Unterhaltung ist noch da: „weiter“ versucht es noch einmal.": "The connection to {0} keeps breaking off ({1}). The conversation is still there: “continue” tries again.",
  "\n⚠ Die Antwort ist am Limit des Servers abgeschnitten. Mit „weiter“ geht sie weiter.\n": "\n⚠ The answer was cut off at the server's limit. Say “continue” to go on.\n",
  "\n⚠ {0} hat nichts geantwortet. Frag noch einmal oder formuliere es anders.\n": "\n⚠ {0} sent no answer. Ask again or put it differently.\n",
  "\n⚠ {0} ist kein Projekt, sondern dein persönlicher Ordner. kodo könnte hier alles lesen: Dokumente, Bilder, Nachrichten.\n": "\n⚠ {0} is not a project but your personal folder. kodo could read everything here: documents, pictures, messages.\n",
  "Nein, ich starte kodo in meinem Projektordner": "No, I will start kodo in my project folder",
  "Ja, hier arbeiten": "Yes, work here",
  "Hier arbeiten?": "Work here?",
  "y oder n": "y or n",
  "Nichts gesendet. Beenden mit /exit, dann: cd <projektordner> und kodo\n": "Nothing was sent. Leave with /exit, then: cd <project folder> and kodo\n",
  "Ordner nicht gefunden: {0}": "Folder not found: {0}",
  "{0} ist dein persönlicher Ordner, kein Projekt. Erst in den Projektordner wechseln, oder ihn mit -d angeben.": "{0} is your personal folder, not a project. Change to the project folder first, or name it with -d.",
  "kodo ist abgestürzt: {0}": "kodo has crashed: {0}",
  "KODO {0}, Node {1}": "KODO {0}, Node {1}",
  "Deine Dateien sind nicht betroffen. Bitte melde den Fehler mit diesen Zeilen und dem, was du zuletzt getan hast.": "Your files are not affected. Please report the fault with these lines and what you did last.",
  "⚠ Gilt nur bis zum Beenden, Speichern ging nicht: {0}\n": "⚠ Holds only until you leave, it could not be saved: {0}\n",
  "{0} ist mit {1} MB zu groß zum Lesen. Mit grep durchsuchen, oder mit bash einen Teil ausgeben.": "{0} is too big to read ({1} MB). Search it with grep, or print a part of it with bash.",
  "Das Suchmuster ist zu aufwendig und wurde abgebrochen: {0} – einfacher formulieren, ohne Wiederholungen in Wiederholungen wie (a+)+": "The search pattern takes too long and was stopped: {0} – write it more simply, without repetitions inside of repetitions such as (a+)+",
  "\n[{0} nicht durchsucht]": "\n[{0} not searched]",
  "zu große Datei": "file that is too big",
  "zu große Dateien": "files that are too big",
  "\n✖ Interner Fehler, bitte melden: {0}\n": "\n✖ Internal fault, please report it: {0}\n",
  "\n… {0}. Strg+C bricht ab.\n": "\n… {0}. Ctrl+C stops it.\n",
  "{0} braucht lange, noch nichts angekommen": "{0} is taking long, nothing has arrived yet",
  "{0} hat {1} Minuten lang nichts geschickt.": "{0} has sent nothing for {1} minutes.",
};
