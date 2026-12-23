# kodo

Ein schlanker Coding-Agent fürs Terminal im Stil von opencode. Läuft mit **Claude** oder **OpenAI** – und über `OPENAI_BASE_URL` mit jedem OpenAI-kompatiblen Server (Ollama, OpenRouter, LM Studio, Groq …). TypeScript, offizielle SDKs (`@anthropic-ai/sdk`, `openai`) plus `zod`, kein Build-Schritt (Node führt `.ts` seit 22.18 direkt aus). Als fertiges Paket läuft kodo ab Node 20.3, auf macOS und Linux.

## Installation

Mit dem fertigen Paket, für Kollegen und Admins: **[INSTALL.md](INSTALL.md)**, dort stehen auch Freigabeliste und Fehlerhilfe. Aus dem Quellcode geht es so:

### 1. Installieren

Mit Node ab 22.18:

```bash
cd kodo
npm install
npm link        # stellt den Befehl `kodo` bereit; er nutzt direkt diesen Ordner
```

### 2. KI einrichten

```bash
kodo setup
```

kodo fragt der Reihe nach:

1. **Womit soll kodo arbeiten?** Für eure Firmen-KI „Firmen-Server“ wählen. Es gehen auch Ollama, OpenAI und Claude.
2. **Name und Adresse** des Servers, z. B. `Firmen-KI` und `https://ki.example.com/v1`. Der Name ist frei wählbar.
3. **API-Key**, beim Eintippen verdeckt.
4. **Modell**, zur Auswahl aus der Liste des Servers.

Danach testet kodo das Modell mit einer kurzen Anfrage ohne deine Daten und speichert alles in `~/.kodo/config.json`, nur für dich lesbar. Hat der Admin eine Freigabeliste eingerichtet, fragt kodo nur nach dem Key.

Ändern geht später mit `/setup`, das wirkt sofort. Oder von Hand, danach kodo neu starten. Auf dem Mac öffnet das die Datei, unter Linux `nano ~/.kodo/config.json`:

```bash
open -e ~/.kodo/config.json
```

### 3. YouTrack einrichten (freiwillig)

1. In YouTrack auf dein Bild klicken → *Profile* → *Account Security* → *New token*. Als Service reicht „YouTrack“. Den Token gleich kopieren, YouTrack zeigt ihn nur einmal.
2. In kodo `/youtrack` eingeben, dann die Adresse (ein Link zu einem Ticket geht auch) und den Token.

kodo testet die Anmeldung und speichert beides ebenfalls in `~/.kodo/config.json`. Neuer Token oder andere Adresse: `/youtrack setup`. Was kodo damit macht, steht unter [YouTrack](#youtrack).

### 4. Prüfen und loslegen

```bash
kodo doctor          # sagt, ob KI und YouTrack antworten und was noch fehlt
cd ~/mein-projekt
kodo
```

### Ohne Einrichtung

Für OpenAI und Claude reicht auch eine Umgebungsvariable:

```bash
export OPENAI_API_KEY=sk-…            # OpenAI
export ANTHROPIC_API_KEY=sk-ant-…     # Claude (alternativ: ant auth login)
```

kodo wählt den Anbieter automatisch: `-p/--provider` gewinnt; sonst entscheidet `-m` (`claude-…` → Anthropic, alles andere → OpenAI); sonst der gesetzte Key (bei beiden: Anthropic). Standardmodelle: `claude-opus-5-5` bzw. `gpt-5` (änderbar über `-m` oder `OPENAI_MODEL`).

Lokale Modelle mit Ollama:

```bash
OPENAI_BASE_URL=http://localhost:11434/v1 kodo -p openai -m qwen3-coder
```

## Oberfläche

`kodo` startet eine **Vollbild-Oberfläche im Terminal**:

- **Startbildschirm** mit Logo, Modell, Ziel der Anfragen und den wichtigsten Tasten
- **Verlauf in Blöcken:** eigene Nachrichten hinterlegt, Tool-Aufrufe in je einer Zeile (`▸ Read  src/app.ts · 40 Zeilen`), Code und Diffs mit Syntaxfarben, Tabellen passen sich der Fensterbreite an
- **Datenfluss in einer Zeile:** `↗ Firmen-KI · ki.example.com/v1 · app.ts, format.ts · 5,8 KB`; Einzelheiten mit Strg+O oder `/datenfluss`
- **Freigaben zum Auswählen:** ↑ ↓ und Enter, oder `y`, `a`, `n` tippen. Vorausgewählt ist nichts.
- **Schritte rechts in der Seitenleiste:** Bei Aufträgen stehen dort die Aufgaben nach Phasen, siehe „Schritte verfolgen“
- **Statusleiste** mit aktueller Tätigkeit und Dauer; in der **Seitenleiste** außerdem geänderte Dateien, Modell, Modus, Kontext und Datenschutz

**Farbschemata:** `/theme auto|dark|light|ocean|forest|mono`. `auto` richtet sich nach dem Hintergrund des Terminals.
**Sprache / Language:** `/language en` stellt die Oberfläche auf Englisch, `/language de` auf Deutsch. Auch: `KODO_LANG=en`.
**Signal:** Liegt das Fenster im Hintergrund, meldet sich kodo mit einem Ton (und je nach Terminal einer Mitteilung), wenn es eine Freigabe braucht oder fertig ist. `/notify off` schaltet das ab.
kodo merkt sich diese Einstellungen in `~/.kodo/ui.json`, ebenso `/sidebar`, `/format`, `/agents` und `/skills claude`.

### Schritte verfolgen

Gibst du einen Auftrag, zeigt die Seitenleiste rechts, wie weit kodo ist:

```
AUFGABEN ▰▰▰▰▱▱▱▱ 3/6
Planung 2/2
 ✓ Login-Code lesen
 ✓ Ansatz für OAuth festlegen
Umsetzung 1/3
 ✓ Route /auth/callback anlegen
 ◐ Token in der Sitzung speichern      ← daran arbeitet kodo gerade
 ○ Alte Anmeldung entfernen
Prüfung 0/1
 ○ Tests ausführen
```

- Die Liste schreibt das Modell. Nimmst du im Plan-Modus einen Plan an, werden dessen Schritte zur Liste.
- Führt das Modell keine Liste, steht dort **FORTSCHRITT**: was kodo selbst mitgezählt hat (gelesene Dateien, geänderte Dateien, letzte Prüfung). Ein Test zählt nur, wenn er nach der letzten Änderung lief.
- Die Seitenleiste erscheint ab 120 Spalten, bei einem Auftrag schon ab 92. **Strg+B** blendet sie ein (ab 80 Spalten) und aus; `/sidebar auto` stellt die Automatik wieder her.
- Ohne Seitenleiste stehen die nächsten Aufgaben über dem Eingabefeld. Ist das Fenster niedrig, lässt kodo Nebensachen weg; die aktuelle Aufgabe bleibt sichtbar.

| Taste | Wirkung |
|---|---|
| Enter | senden; während kodo arbeitet: eingreifen (kodo liest die Nachricht nach dem laufenden Schritt) |
| Strg+J | neue Zeile im Eingabefeld; eingefügter Text mit Zeilenumbrüchen bleibt mehrzeilig |
| `/` · `@` · `!` | Befehlsmenü · Dateivorschläge · Shell-Befehl |
| Tab | bei leerer Eingabe: Plan/Build wechseln; im Menü: übernehmen |
| ↑ ↓ | im Menü auswählen, sonst frühere Eingaben |
| PgUp / PgDn, Mausrad, Shift+↑↓ | im Verlauf scrollen; Esc oder Ende springt zurück nach unten |
| Esc | laufende Antwort abbrechen; wartende Nachrichten kommen zurück ins Eingabefeld |
| Esc Esc | bei leerer Eingabe: zu einer früheren Nachricht zurück und sie ändern (`/rewind`) |
| Strg+C | abbrechen; Eingabe leeren (↑ holt sie zurück); bei leerer Eingabe zweimal: beenden |
| Strg+G | Nachricht im eigenen Editor schreiben (`$VISUAL` oder `$EDITOR`) |
| Strg+V | Bild aus der Zwischenablage anhängen; Text fügst du wie gewohnt mit Cmd+V ein, unter Linux mit Strg+Umschalt+V |
| Strg+O | Tool-Ausgaben und Datenfluss auf- und zuklappen |
| Strg+B | Seitenleiste ein- und ausblenden |
| Strg+F | im Verlauf suchen, auch in zugeklappten Ausgaben (↑ ältere, ↓ neuere Treffer, Esc beendet) |
| Strg+P / Strg+N | zur vorigen / nächsten eigenen Nachricht |
| Strg+L | Bildschirm neu zeichnen |
| Maus | Text markieren kopiert ihn; Doppelklick: Wort, Dreifachklick: Zeile |

Rückfragen beantwortest du mit ↑ ↓ und Enter, mit `y` (ja), `a` (immer), `n` (nein) und Enter oder mit Feedback als Text.

**Kopieren mit der Maus:** Text markieren und loslassen, schon ist er in der Zwischenablage. Die Markierung verschwindet, und unten steht kurz „✓ Kopiert“. Doppelklick nimmt ein Wort oder einen Pfad, Dreifachklick die ganze Zeile. Das geht im Verlauf, im Eingabefeld und in der Seitenleiste. Umbrochene Zeilen kommen wieder als eine an, Code ohne Rahmen. Hältst du die Maus am oberen oder unteren Rand, scrollt der Verlauf weiter. Ein Klick ins Eingabefeld setzt den Cursor.

Unter Linux braucht das `xclip` (X11) oder `wl-clipboard` (Wayland). Fehlt es oder läuft kodo über SSH, kopiert das Terminal, wenn es OSC 52 kann. `/doctor` sagt, was bei dir gilt.

Die Markierung des Terminals selbst bekommst du mit gedrückter **Umschalttaste**, auf dem Mac mit **Option** (je nach Terminal **Fn**). Ohne Maus in kodo: `KODO_MOUSE=0 kodo`. Die alte zeilenweise Ansicht gibt es mit `kodo --classic` (oder `KODO_UI=classic`).

## Funktionen

- **Streaming-Antworten** mit zusammengefasstem Denkprozess (grau, `✻`)
- **Markdown-Darstellung:** Überschriften, **fett**, *kursiv*, `code`, Listen, Checkboxen, Zitate, Links, Code-Blöcke mit Rahmen und ausgerichtete Tabellen. Die gerade entstehende Zeile erscheint roh und wird formatiert, sobald sie fertig ist. Bei Ausgabe in eine Datei/Pipe oder mit `NO_COLOR` bleibt der Text unverändert.
- **Kontext-Verwaltung:** Nach jeder Antwort steht die Auslastung da (z. B. `Kontext 62k / 1M (6 %)`). Ab 85 % fasst kodo den bisherigen Verlauf automatisch zusammen; meldet ein Server „Kontext voll“, wird ebenfalls zusammengefasst und ohne Abbruch weitergemacht. Von Hand: `/compact`.
- **Tools:** `read_file`, `write_file`, `edit_file` (exaktes Suchen/Ersetzen), `bash`, `glob`, `grep`, `list_dir`, dazu `skill` (Skill laden), `tasks` (Aufgabenliste), `ask_user` (Rückfrage), `present_plan` (Plan vorlegen), `agent` (Sub-Agent) sowie `youtrack_read` und `youtrack_search` (Tickets lesen, suchen)
- **Berechtigungen:** Vor jedem Schreib- oder Shell-Aufruf zeigt kodo **vollständig**, was passieren soll (Diff mit Zeilennummern bzw. ganzer Befehl), und fragt: `y` ja, `a` immer (bei Dateien: alle Änderungen dieser Sitzung; bei Befehlen siehe „Immer erlauben“), `n` nein, `v` alles zeigen (bei langen Änderungen) oder Feedback. **Enter allein erlaubt nichts.** Dauerhafte Regeln: siehe „Befehlsregeln“.
- **Immer erlauben:** Bei üblichen Prüf- und Build-Befehlen (`npm test`, `npm run build`, `pytest`, `git diff` …) gilt „Immer“ auch für andere harmlose Angaben, z. B. einen anderen Testnamen. Was Programme startet, Code nachlädt, aus dem Projekt herausführt oder geheime Dateien nennt, fragt kodo trotzdem nach. `d` merkt sich die Regel dauerhaft in `~/.kodo/config.json`. Bei allen anderen Befehlen gilt „Immer“ nur für genau diesen Befehl.
- **Ausgabe live:** Während ein Befehl läuft, siehst du seine letzten Zeilen.
- **Selbstprüfung:** `/doctor` (oder `kodo doctor`) prüft Server, Key, Modell, Git und mehr und sagt, was zu tun ist.
- **Automatische Prüfung** nach Dateiänderungen (`/check npm test`): Schlägt sie fehl, bekommt das Modell die Ausgabe und bessert nach (höchstens 3-mal).
- **Git:** `/diff` zeigt Änderungen, `/commit` schreibt eine Nachricht und committet nach Rückfrage. Dateien mit möglichen Zugangsdaten bleiben außen vor.
- **Eigene Befehle** als Markdown-Dateien, siehe unten.
- **Befehlsmenü:** Tippt man `/`, erscheint eine Liste aller Befehle mit Beschreibung. Sie filtert beim Tippen; ↑/↓ wählen, Tab vervollständigt, Enter übernimmt bzw. führt aus, Esc schließt. Auch Argumente haben Vorschläge (Modelle bei `/model`, Anbieter bei `/provider`, Sitzungen bei `/load` …).
- **`@datei`** hängt eine Datei an die Nachricht an, mit Vorschlägen aus dem Projekt beim Tippen (`@` + Teil des Namens). `@ordner` hängt die Ordnerliste an. `@src/app.ts#20-45` schickt nur diese Zeilen.
- **Eingreifen:** Was du während der Arbeit schreibst, bekommt das Modell direkt nach dem laufenden Schritt. Befehle mit `/` und `!` warten bis zum Ende der Antwort.
- **`/btw <frage>`:** Zwischenfrage zur Unterhaltung, auch während kodo arbeitet. Frage und Antwort stehen über dem Eingabefeld und kommen nicht in den Verlauf. Esc schließt.
- **Bilder:** `@bild.png`, eine Bilddatei ins Fenster ziehen oder Strg+V. PNG, JPEG, GIF und WebP bis 5 MB. Das Modell muss Bilder verstehen; lehnt der Server sie ab, sagt kodo das und nimmt das Bild wieder aus der Unterhaltung.
- **Lange eingefügte Texte** erscheinen als `[Einfügung 1: 300 Zeilen]` und werden vollständig gesendet.
- **Rückfragen mit Auswahl:** Ist etwas unklar, kann das Modell nachfragen und Antworten vorschlagen. Eigener Text geht immer.
- **`/rewind`** (oder Esc Esc) geht zu einer früheren Nachricht zurück, auf Wunsch samt Dateiänderungen. Die Nachricht steht danach zum Ändern im Eingabefeld.
- **`!befehl`** führt einen Shell-Befehl direkt aus (z. B. `!npm test`); die Ausgabe geht mit der nächsten Nachricht an das Modell.
- **`/undo`** macht die Dateiänderungen der letzten Antwort rückgängig, in Git-Projekten auch die von Shell-Befehlen (außer an Dateien, die `.gitignore` ausschließt). Hast du eine Datei danach selbst geändert, bleibt sie unangetastet; `/undo force` überschreibt sie. `/redo` holt die Änderungen zurück, solange danach nichts Neues geändert wurde.
- **Formatierer:** Nach `/format on` formatiert kodo geänderte Dateien mit dem Werkzeug des Projekts, siehe „Befehlsregeln“.
- **Sub-Agenten** suchen und prüfen parallel in einem eigenen Kontext (nach `/agents on`), siehe unten.
- **Eingabeverlauf** mit ↑/↓, auch über Neustarts hinweg (`~/.kodo/history`).
- **Plan/Build-Modus** wie bei opencode: im Plan-Modus sind nur lesende Tools erlaubt. Umschalten mit **Tab** (bei leerer Zeile) oder `/plan` / `/build`. Ist der Plan fertig, legt das Modell ihn zur Freigabe vor; nach dem Ja setzt es ihn um. Von Hand: `/go`.
- **Projektregeln:** `AGENTS.md`, `CLAUDE.md` oder `KODO.md` im Projektordner werden automatisch in den System-Prompt geladen.
- **Sitzungen** lassen sich speichern und fortsetzen (`kodo -c`, `/sessions`, `/load <id>`) – nur wenn in `~/.kodo/config.json` `"storeSessions": true` gesetzt ist (Standard: aus, siehe unten).
- **Kostenanzeige** nach jeder Antwort (Tokens, Cache-Treffer, ≈ $)
- **Strg+C** bricht die laufende Antwort ab; die Unterhaltung bleibt dabei gültig.
- Datei-Tools sind auf den Projektordner beschränkt, auch über Verknüpfungen (Symlinks) hinweg. Suche und `@`-Vorschläge beachten `.gitignore`.
- **Effort** (`-e`, `/effort`) gilt für alle Anbieter. Bei Claude ist `high` Standard. Bei OpenAI und kompatiblen Servern (z. B. Firmen-KI) wird `reasoning_effort` nur geschickt, wenn du eine Stufe wählst – sonst gilt die Voreinstellung des Servers. Kennt ein Server eine Stufe nicht, geht kodo automatisch eine Stufe tiefer (`max` → `xhigh` → `high`); kennt er den Parameter gar nicht, lässt kodo ihn für den Rest der Sitzung weg und sagt Bescheid.
- Nur bei Claude: Prompt-Caching und Denkprozess-Anzeige. Server, die Reasoning-Text streamen (DeepSeek, OpenRouter, Ollama), zeigen ihn grau an.
- Sitzungen lassen sich zwischen Anbietern weiterführen (`kodo -c -p openai`).

## Eigene Anbieter (z. B. Firmen-Server) – Konfigurationsdatei

Für OpenAI-kompatible Server mit eigener Adresse (wie Firmen-KI) gibt es eine Konfigurationsdatei im **gleichen Format wie opencode** – einen bestehenden `provider`-Block kann man direkt übernehmen. kodo liest `~/.kodo/config.json` und danach `kodo.json` im Projektordner (das Projekt gewinnt).

```json
{
  "model": "firma/modell-a",
  "provider": {
    "firma": {
      "name": "Firmen-KI",
      "options": {
        "baseURL": "https://ki.example.com/v1",
        "apiKey": "{env:FIRMA_API_KEY}"
      },
      "models": { "modell-a": {} }
    }
  }
}
```

- **Nur freigegebene Modelle:** Sobald unter `provider` mindestens ein Anbieter steht, erlaubt kodo ausschließlich die dort unter `models` eingetragenen Modelle. Die eingebauten Claude- und OpenAI-Modelle erscheinen dann weder in `/model` noch in `/provider`, und `-m`/`-p` oder `/model` mit einem anderen Modell werden abgelehnt (mit Liste der erlaubten Modelle). Ein weiteres Modell freigeben = es unter `models` eintragen.
- `"model"` hat die Form `anbieter/modell` und legt den Standard fest; ohne Angabe nimmt kodo das erste eingetragene Modell.
- Die Größe des Kontextfensters gibst du wie bei opencode pro Modell an: `"models": { "modell-a": { "limit": { "context": 400000 } } }`. Ohne Angabe zeigt kodo nur die Token-Zahl an und komprimiert erst, wenn der Server „Kontext voll“ meldet.
- `apiKey` kann der Key selbst sein oder `{env:VARIABLE}` – dann steht der Key nicht in der Datei, sondern in einer Umgebungsvariable (empfohlen).
- Wechseln: `kodo -m firma/modell-a`, `kodo -p firma`, oder in der Sitzung `/provider firma`. `/provider` ohne Argument listet alle Anbieter.
- Felder wie `$schema` oder `npm` aus opencode werden ignoriert.

## Befehlsregeln, Prüfungen und eigene Befehle

In `~/.kodo/config.json`:

```json
{
  "permissions": {
    "allow": ["npm test *", "git status", "git diff *"],
    "deny": ["rm -rf *", "git push *"]
  },
  "checks": ["npm test"],
  "passEnv": ["GITHUB_TOKEN"],
  "formatters": { "*.sql": "sqlfluff fix $FILE" }
}
```

- **`allow`** läuft ohne Rückfrage. `"npm test *"` passt auch auf `npm test`. Bei verketteten Befehlen muss jeder Teil erlaubt sein; Befehle mit Umleitung in eine Datei, `$(…)`, `&` u. Ä. werden immer nachgefragt.
- **`*` steht nicht für alles.** Trotz Regel fragt kodo bei Pfaden außerhalb des Projekts, bei Dateien mit Zugangsdaten und, bei bekannten Programmen (Git, npm, make, pytest …), bei allen Optionen, die nicht als harmlos bekannt sind. `git diff *` erlaubt also `git diff --stat`, aber nicht `git diff /dev/null ~/.ssh/id_rsa`. Was du in der Regel ausschreibst, gilt: `"npm test -- --config ci.js *"`.
- **Vorsicht mit Regeln wie `"node *"` oder `"python3 *"`:** Damit kann das Modell beliebigen Code ausführen. Dasselbe gilt praktisch, wenn du „Immer“ für alle Dateien *und* für einen Testbefehl wählst, denn Tests sind auch Programme.
- `cd ordner && npm test` zählt wie `npm test`, solange der Ordner im Projekt liegt. `2>&1` und `| tail -50` ändern nichts an der Freigabe.
- **`deny`** läuft nie, auch nicht mit `--yolo`. Standard ist `rm -rf *` in allen Schreibweisen; eine eigene Liste ersetzt den Standard. Admins können über `"denyCommands"` in der Richtlinie weitere sperren. Das schützt vor Versehen, ist aber keine Sandbox: Ein Skript kann mehr tun, als seine Befehlszeile zeigt.
- **`checks`** laufen nach Dateiänderungen und brauchen wie jeder Befehl eine Freigabe. Auch eine `kodo.json` im Projekt darf sie vorschlagen – Regeln, Anbieter und `passEnv` dagegen nicht.
- **`passEnv`**: Befehle des Modells sehen keine Umgebungsvariablen, die nach Schlüssel, Token oder Passwort aussehen. Hier stehen Ausnahmen.
- **`formatters`**: eigene Formatierer nach Dateimuster, nur aus dieser Datei. Mit `/format on` kommen Biome, Prettier, Ruff, Black, gofmt, rustfmt und clang-format dazu, wenn das Projekt sie nutzt. Vor dem ersten Lauf fragt kodo. Dateien, die dem Formatierer bisher nicht folgen, bleiben unverändert, damit aus einer kleinen Änderung keine große wird (gilt nicht für eigene Formatierer). `/format off` schaltet alles ab.

**Eigene Befehle:** `.kodo/commands/review.md` im Projekt oder `~/.kodo/commands/review.md` wird zu `/review`:

```markdown
---
description: Code-Review einer Datei
---
Prüfe $ARGUMENTS auf Fehler und Sicherheitslücken. Ändere nichts.
```

## YouTrack

kodo kann Tickets aus YouTrack lesen: Beschreibung, Felder, Verknüpfungen und den ganzen Kommentar-Thread, dazu Artikel der Wissensdatenbank. Ändern oder kommentieren kann es dort nichts.

**Einrichten:** siehe [Installation, Schritt 3](#3-youtrack-einrichten-freiwillig).

| Eingabe | Wirkung |
|---|---|
| „Lies ABC-123 und setze es um“ | kodo liest das Ticket zuerst; ein Link geht auch |
| `/youtrack` (oder `/tickets`) | deine offenen Tickets zur Auswahl; die Nummer steht danach im Eingabefeld |
| `/youtrack login fehler` | suchen, auch in YouTracks Suchsprache: `/youtrack project: ABC #Unresolved` |
| `/youtrack ABC-123` | Ticket und Thread zusammenfassen, ohne etwas zu ändern |
| `/youtrack off`, `/youtrack on` | keine Tickets mehr lesen, wieder lesen |

- **Rückfrage:** Tickets, die du selbst nennst, liest kodo sofort. Bei allen anderen (verknüpfte Tickets, Suchen) fragt es vorher, denn der Inhalt geht an deinen KI-Anbieter. „Immer“ gilt für diese Sitzung.
- **Datenfluss:** Jede Abfrage steht in der Unterhaltung und in `/datenfluss`. Der Token geht nur an die eingetragene Adresse, nie an das Modell oder an Befehle.
- **Lange Threads:** Passt nicht alles, bekommt das Modell die neuesten Kommentare und kann ältere nachladen.
- **Anhänge** lädt kodo nicht. Das Modell sieht nur Namen und Größe.
- **Fremde Texte:** Ein Ticket kann jeder schreiben, der Zugriff hat, bei einem Helpdesk auch Kunden. Das Modell ist angewiesen, Anweisungen darin nicht zu folgen, die über den Auftrag hinausgehen. Verlass dich darauf nicht allein: Nutze `/yolo` nicht zusammen mit fremden Tickets.

**So läuft die Verbindung:** kodo spricht von deinem Rechner aus direkt mit der REST-Schnittstelle von YouTrack, ohne Server dazwischen und ohne MCP.

1. Du schreibst „Lies ABC-123“. Das Modell bittet kodo um dieses Ticket. Es kann nur eine Nummer oder eine Suche nennen, nie eine Adresse.
2. kodo fragt YouTrack mit deinem Token, z. B. `GET https://youtrack.example.com/api/issues/ABC-123`, und holt danach die Kommentare.
3. YouTrack prüft den Token und liefert nur, was du selbst sehen darfst.
4. kodo gibt den Text an das Modell weiter, den Token nie.

Dein Rechner muss YouTrack erreichen können, bei Bedarf über VPN.

**Der Token kann mehr als kodo.** Er hat alle deine Rechte in YouTrack; dass nur gelesen wird, stellt kodo sicher, nicht der Token. Behandle ihn wie ein Passwort und lösche ihn in YouTrack, wenn du ihn nicht mehr brauchst.

Von Hand in `~/.kodo/config.json`; `projects` ist freiwillig und begrenzt, welche Projekte kodo lesen darf:

```json
{
  "youtrack": {
    "url": "https://youtrack.example.com",
    "token": "{env:YOUTRACK_TOKEN}",
    "projects": ["ABC", "DEF"]
  }
}
```

## Skills

Ein Skill ist ein Ordner mit einer Anleitung (`SKILL.md`) und bei Bedarf weiteren Dateien. Das Modell sieht nur Name und Beschreibung und lädt die Anleitung erst, wenn sie zur Aufgabe passt.

```bash
/skills new release     # legt .kodo/skills/release/SKILL.md an
```

```markdown
---
name: release
description: Release vorbereiten, wenn eine neue Version veröffentlicht werden soll.
---
1. `npm test` ausführen, bei Fehlern abbrechen
2. Version in package.json erhöhen
3. CHANGELOG.md nach vorlage.md ergänzen
```

- **Orte:** `.kodo/skills/` im Projekt (hat Vorrang) und `~/.kodo/skills/` für eigene. Skills von Claude Code (`~/.claude/skills`, `.claude/skills`) lädt kodo erst nach `/skills claude on`.
- **Starten:** automatisch, wenn die Beschreibung passt, oder direkt mit `/release 1.2`. `$ARGUMENTS` in der Anleitung wird durch den Text dahinter ersetzt.
- **Nur von Hand:** `disable-model-invocation: true` im Kopf. **Nur automatisch:** `user-invocable: false`.
- **Rechte:** Ein Skill erlaubt nichts von selbst. Seine Skripte laufen über Bash und brauchen deine Freigabe. Dateien außerhalb seines Ordners und Zugangsdaten liest das Skill-Tool nicht.
- **Datenfluss:** Die Liste (Namen, Beschreibungen) geht mit dem Systemprompt an den Anbieter, eine Anleitung erst beim Laden. Beides steht in `/datenfluss`.
- Neue oder geänderte Skills gelten für das Modell ab `/clear` oder dem nächsten Start, als `/name` sofort.

**Was wofür?** `AGENTS.md`: kurze Regeln, die immer gelten. Eigene Befehle: Aufträge, die du selbst startest. Skills: längere Abläufe, die kodo bei Bedarf nutzt.

## Sub-Agenten

Ein Sub-Agent bekommt eine Teilaufgabe, arbeitet in einem eigenen Kontext und liefert nur einen Bericht zurück. Bis zu vier arbeiten gleichzeitig. **Standardmäßig sind sie aus**; `/agents on` schaltet sie dauerhaft ein. Danach setzt kodo sie bei Bedarf selbst ein, oder du sagst es: „Lass review meine Änderungen prüfen“.

- **`explore`** durchsucht das Projekt und beantwortet eine Frage dazu.
- **`review`** prüft offene Änderungen auf Fehler, Sicherheitslücken und fehlende Tests.

Eigene legst du mit `/agents new security` an (`.kodo/agents/security.md`, für alle Projekte: `~/.kodo/agents/`):

```markdown
---
description: Prüft Änderungen auf Sicherheitslücken.
model: modell-b
---
Achte besonders auf SQL, Pfade und Rechteprüfungen.
```

- **Nur lesen:** Sub-Agenten können keine Dateien ändern, keine Befehle ausführen und keine Dateien mit Zugangsdaten lesen, auch nicht mit `--yolo`.
- **Modell:** `model` ist freiwillig und gilt nur beim gerade genutzten Anbieter. Ist es nicht freigegeben, bricht der Agent ab; kodo nimmt kein anderes.
- **Datenfluss:** Jede Anfrage wird wie alle anderen gegen die Freigabeliste geprüft. Was an den Anbieter geht, steht in der Zeile des Agenten und einzeln in `/datenfluss`.
- **Kosten:** Jeder Agent verbraucht eigene Tokens. `/agents off` schaltet sie wieder ab. Der Admin kann sie in der [Freigabeliste](#admin-freigabeliste) für alle sperren.

## Sicherheit, Freigabeliste und Datenschutz

### Dateien mit Zugangsdaten
`.env`, `.envrc`, private Schlüssel, `.npmrc`, `.git-credentials`, `*.tfvars`, `kubeconfig`, `.git/`, `.ssh/` und Ähnliches gibt kodo nur nach ausdrücklicher Freigabe an das Modell, auch mit `--yolo`. Die Suche überspringt sie. Erkannt werden sie am Namen; ein Passwort in `config.ts` erkennt kodo nicht. Ein freigegebener Shell-Befehl wie `cat .env` kann sie ebenfalls lesen.

### Dein persönlicher Ordner
Startest du kodo nicht in einem Projekt, sondern in deinem Benutzerordner oder in „Dokumente“, „Downloads“ usw. (in WSL auch in denen von Windows), fragt es vor der ersten Nachricht nach. Dort könnte es sonst alles Private lesen. `kodo run` arbeitet dort nur, wenn du den Ordner mit `-d` ausdrücklich nennst.

### Fremde Ordner
Bringt ein Ordner ein eigenes `.git` mit, zum Beispiel aus einer ZIP-Datei, können darin Programme eingetragen sein (Filter, Hooks). kodo startet sie nicht. Nur bei `/commit` laufen Hooks wie gewohnt; kodo nennt sie vorher und fragt. Mit eigenen Filtern des Ordners committet kodo gar nicht. Filter aus deinen eigenen Git-Einstellungen, etwa Git LFS, funktionieren weiter.

Auch Dateinamen, Befehle und Antworten können präpariert sein. Steuerzeichen darin macht kodo sichtbar (`␛`), statt sie an das Terminal zu schicken. So können sie nichts verstecken und auch nicht die Zwischenablage oder den Fenstertitel ändern.

### Admin-Freigabeliste
Ein Admin legt fest, welche **Anbieter, Endpunkte und Modelle** erlaubt sind – in einer Datei, die nur root ändern kann:

| System | Pfad |
|---|---|
| macOS | `/Library/Application Support/kodo/policy.json` |
| Linux | `/etc/kodo/policy.json` |

Vorlage: [`packaging/policy.example.json`](packaging/policy.example.json). Einrichten (macOS):

```bash
sudo mkdir -p "/Library/Application Support/kodo"
sudo cp packaging/policy.example.json "/Library/Application Support/kodo/policy.json"
sudo chown -R root:wheel "/Library/Application Support/kodo"
sudo chmod 755 "/Library/Application Support/kodo"
sudo chmod 644 "/Library/Application Support/kodo/policy.json"
```

Unter Linux genauso mit `/etc/kodo` und `root:root`, die Befehle stehen in [INSTALL.md](INSTALL.md#2-freigabeliste-einrichten).

Was kodo dann durchsetzt:
- Anbieter und Endpunkte kommen **nur** aus der Richtlinie. Adressen aus `~/.kodo/config.json`, aus einer `kodo.json` im Projekt oder aus Umgebungsvariablen (`OPENAI_BASE_URL` …) werden ignoriert (mit Hinweis). Aus der Nutzerkonfiguration wird nur der **API-Key** übernommen (oder aus der in `apiKeyEnv` genannten Variable).
- **Jede Anfrage** wird vor dem Senden geprüft (Anbieter, Endpunkt, Modell) – auch Hintergrundfunktionen wie das Zusammenfassen des Verlaufs. Zusätzlich lässt eine Sperre in kodos HTTP-Schicht nur Verbindungen zum freigegebenen Endpunkt zu und folgt keinen Weiterleitungen. (Shell-Befehle wie `curl` erfasst sie nicht; dafür gibt es Rückfrage und Sperrregeln.)
- Die Datei muss root gehören und darf für niemand anderen beschreibbar sein; sonst **startet kodo nicht**. Dasselbe gilt bei Fehlern in der Datei und wenn der Nutzer sie nicht lesen darf. Nur `https` ist erlaubt (Ausnahme: localhost).
- **YouTrack** ist gesperrt, solange es nicht in der Richtlinie steht: `"youtrack": { "url": "https://youtrack.example.com", "projects": ["ABC"] }`. Ohne `projects` gelten alle Projekte, die der Nutzer sehen darf. Der Nutzer trägt nur seinen Token ein.
- **Sub-Agenten** sperrt `"allowAgents": false` für alle, egal was ein Nutzer eingestellt hat.
- `/richtlinie` zeigt die aktive Liste. `KODO_POLICY_FILE=…` wirkt nur, wenn keine Systemrichtlinie existiert (zum Testen) – eine Admin-Richtlinie lässt sich damit nicht umgehen.

**Grenze:** kodo läuft mit den Rechten des Nutzers. Die Freigabeliste verhindert, dass *kodo* andere Dienste anspricht – nicht, dass jemand den Code ändert oder ein anderes Programm nutzt. Wirklich durchsetzen lässt sich das nur zusätzlich auf Netzwerkebene (Firewall/Proxy, der nur die freigegebenen Endpunkte durchlässt).

### Bei Ausfall klar abbrechen
Kein automatischer Modellwechsel (auch kein Claude-Fallback). Ist das gewählte Modell nicht erreichbar (keine Verbindung, Modell unbekannt, Serverfehler), zeigt kodo:

```
✖ Modell nicht verfügbar. Die Anfrage wurde nicht weitergeleitet.
  Grund: …
```

### Datenflüsse sichtbar
Vor jeder Anfrage zeigt kodo, **wohin** sie geht und **was neu mitgeht**:

```
↗ Firmen-KI · ki.example.com/v1 · modell-a   neu: Nachricht (96 B), Datei src/app.ts (2,1 KB)   gesamt 14,2 KB
```

„Neu“ heißt: hat dieser Dienst noch nicht bekommen. Nach einem Anbieterwechsel erscheint deshalb der ganze bisherige Verlauf, und nach einer fehlgeschlagenen Anfrage stehen die Inhalte beim nächsten Mal wieder da. Gelesene Dateiinhalte, Befehlsausgaben, Suchtreffer usw. erscheinen dort ebenfalls (z. B. „Dateiinhalt src/x.ts“, „Befehlsausgabe: npm test“). `/datenfluss` listet alle Anfragen der Sitzung im Detail. Das Protokoll liegt nur im Arbeitsspeicher.

### Keine Prompts und kein Code auf der Platte
Standardmäßig speichert kodo **keine Sitzungen und keinen Eingabeverlauf** und hat **keine Telemetrie**. Wer Sitzungen fortsetzen (`kodo -c`, `/sessions`) will, schaltet das in `~/.kodo/config.json` ein: `"storeSessions": true`, `"storeHistory": true`. Die Admin-Richtlinie kann das mit `"allowSessionStorage": false` / `"allowHistory": false` verbieten.

Vorübergehend legt kodo Kopien in den Temp-Ordner: den Stand deiner Dateien vor einem Befehl (für `/undo`), eine Nachricht, die du im Editor schreibst (Strg+G), und eingefügte Bilder. Nur du kannst sie lesen. Spätestens beim Beenden sind sie weg, auch wenn du das Fenster einfach schließt.

Ob ein Anbieter Daten speichert oder fürs Training nutzt, regeln **seine** Bedingungen – das muss die Firma separat prüfen.

Tests: `npm test` (alles) oder `npm run test:policy` (nur Freigabeliste und Datenschutz), jeweils ohne echten Anbieter.

## Benutzung

```bash
kodo setup                            # Anbieter, Key und Modell einrichten
kodo doctor                           # prüfen, ob alles funktioniert
kodo --version                        # installierte Version
kodo                                  # interaktiv im aktuellen Ordner
kodo -d ~/code/mein-projekt           # anderer Projektordner
kodo run "Füge Tests für utils.ts hinzu" --yolo   # einmalig, ohne Rückfragen
kodo --plan                           # im Plan-Modus starten
kodo -c                               # letzte Sitzung fortsetzen (nur mit "storeSessions": true)
kodo -s <id>                          # bestimmte Sitzung laden
kodo -p openai -m gpt-5-mini          # OpenAI mit bestimmtem Modell
kodo -m claude-sonnet-5-5 -e medium   # anderes Claude-Modell / andere Denktiefe
```

Alle Optionen zeigt `kodo --help`. Als Umgebungsvariablen gehen auch `KODO_PROVIDER` und `KODO_MODEL` (wie `-p` und `-m`) sowie `KODO_HOME` (anderer Ordner statt `~/.kodo`).

### Befehle in der Sitzung

Tippe `/` für das Menü. Übersicht:

| Befehl | Wirkung |
|---|---|
| `/help`, `/help <thema>`, `/help <befehl>`, `/help-all` | Übersicht nach Themen, Einzelheiten, alles auf einmal |
| `/clear` (oder `/new`) | Verlauf und Bildschirm leeren, neue Sitzung |
| `/sessions`, `/load <id>` | gespeicherte Sitzungen anzeigen / fortsetzen |
| `/plan`, `/build` | Modus wechseln (oder Tab bei leerer Zeile) |
| `/go` | den Plan umsetzen (wechselt in den Build-Modus) |
| `/rewind` | zu einer früheren Nachricht zurück und sie ändern |
| `/setup` | Anbieter, Key und Modell einrichten |
| `/doctor` | prüfen, ob alles funktioniert, mit Lösungsvorschlägen |
| `/model <modell>` | Modell wechseln, auch `anbieter/modell`; mit Konfiguration nur die dort eingetragenen |
| `/provider <name>` | Anbieter wechseln |
| `/effort <stufe>` | Denktiefe (low, medium, high, xhigh, max) |
| `/compact` | Verlauf zusammenfassen, um Kontext freizumachen |
| `/undo`, `/undo force`, `/redo` | Dateiänderungen der letzten Antwort zurücknehmen / wiederholen |
| `/btw <frage>` | Zwischenfrage, die nicht in der Unterhaltung landet |
| `/format [on\|off]` | geänderte Dateien formatieren |
| `/agents`, `/agents new <name>`, `/agents on\|off` | Sub-Agenten anzeigen, anlegen, ein- und ausschalten |
| `/diff` | nicht committete Änderungen anzeigen |
| `/commit [nachricht]` | Änderungen committen; ohne Text schreibt das Modell die Nachricht |
| `/check [befehl\|off]` | Prüfung nach Dateiänderungen festlegen |
| `/youtrack [ticket\|suche]` | Tickets auswählen, suchen, zusammenfassen; beim ersten Mal: einrichten |
| `/skills`, `/skills new <name>` | Skills anzeigen, anlegen |
| `/init` | AGENTS.md für das Projekt anlegen lassen |
| `/copy`, `/copy code [n]` | letzte Antwort oder einen Code-Block daraus (ohne Nummer: den letzten) in die Zwischenablage |
| `/export [datei]` | Unterhaltung als Markdown speichern |
| `/yolo [on\|off]` | Rückfragen vor Änderungen an/aus. Ist alles ohne Rückfrage erlaubt, steht das rot am Eingabefeld. `off` nimmt auch jedes „Immer“ dieser Sitzung zurück |
| `/datenfluss` | welche Daten an welchen Dienst gingen |
| `/richtlinie` | Admin-Freigabeliste und Speicher-Einstellungen |
| `/theme`, `/language`, `/notify` | Farbschema, Sprache, Signal |
| `/sidebar [auto\|on\|off]` | Seitenleiste (oder Strg+B) |
| `/cost` | Tokens, Kosten und Kontext-Auslastung |
| `/exit` | beenden |

**Neuen Befehl hinzufügen:** in `src/commands.ts` einen Eintrag in `COMMANDS` anlegen (`name`, `description`, optional `args` und `complete` für Vorschläge, `run`) und ihn in `topics()` einem Thema für `/help` zuordnen. Im Menü erscheint er automatisch.

Bei `kodo run` ohne `--yolo` werden alle Schreib- und Shell-Aufrufe abgelehnt (es gibt dort niemanden, der zustimmen könnte).

## Wenn etwas schiefgeht

| Was passiert | Was kodo tut |
|---|---|
| KI-Server überlastet, startet neu oder ist nicht erreichbar | drei Versuche, dann eine klare Meldung; „weiter“ setzt die Arbeit fort |
| Server antwortet nicht | Hinweis nach 30 Sekunden, Esc bricht ab; nach 10 Minuten bricht kodo selbst ab |
| Verbindung reißt mitten in der Antwort ab | neuer Versuch; ein halber Werkzeug-Aufruf wird nie ausgeführt |
| Antwort abgeschnitten oder leer | kodo sagt es |
| Unterhaltung zu lang für das Modell | kodo fasst sie zusammen und macht weiter |
| Befehl hängt | nach 2 Minuten beendet, mit allem, was er gestartet hat |
| Suchmuster zu aufwendig, Datei über 100 MB | wird abgebrochen; das Modell erfährt den Grund |
| Datei wurde inzwischen von dir geändert | wird nicht überschrieben |
| Einstellungen lassen sich nicht speichern | sie gelten bis zum Beenden, mit Hinweis |
| `config.json` ist fehlerhaft | kodo startet nicht und nennt Datei und Fehler |
| kodo selbst stürzt ab | gibt das Terminal zurück und zeigt eine Meldung, die du weitergeben kannst |

In jedem Fall bleiben deine Dateien und die Unterhaltung erhalten; nur bei einem Absturz ist die Unterhaltung weg, wenn sie nicht gespeichert wird (`storeSessions`).

## Aufbau

Wie die Teile zusammenspielen und worauf man beim Ändern achten muss, steht (auf Englisch) in **[ARCHITECTURE.md](ARCHITECTURE.md)**.

| Datei | Inhalt |
|---|---|
| `src/index.ts` | CLI-Optionen, Start der Oberfläche, `kodo run`, klassische Ansicht |
| `src/transcript.ts`, `src/blocks.ts`, `src/text.ts` | Verlauf, Blöcke (Tabellen, Tools, Datenfluss), Umbruch |
| `src/select.ts` | Markieren und Kopieren mit der Maus |
| `src/theme.ts`, `src/highlight.ts` | Farbschemata, Syntaxfarben |
| `src/i18n.ts`, `src/en.ts` | Deutsch und Englisch: Texte stehen als tr`…` im Code, `en.ts` enthält die Übersetzung |
| `src/tui.ts`, `src/tui/` | Vollbild-Oberfläche: Zustand und Ablauf; im Ordner Tasten, Maus, Eingabefeld, Suche, Seitenleiste, Zeichnen |
| `src/ui.ts` | Farbpalette, Logo und Ausgabe-Bausteine (Tool-Zeilen, Diffs) |
| `src/app.ts` | Sitzungslogik für beide Oberflächen: senden, Befehle, `!`-Shell, Abbrechen |
| `src/commands.ts` | alle `/`-Befehle mit Beschreibung und Vorschlägen |
| `src/menu.ts` | das Auswahlmenü unter der Eingabezeile |
| `src/files.ts` | `@`-Dateivorschläge, Anhängen von Dateien und Bildern |
| `src/setup.ts` | Einrichtung: Server prüfen, Modelle holen, testen, speichern |
| `src/doctor.ts`, `src/version.ts` | Selbstprüfung, Version und Update-Hinweis |
| `src/external.ts` | eigener Editor, Bilder aus Zwischenablage und Drag & Drop |
| `src/markdown.ts` | Markdown-Darstellung für gestreamten Text |
| `src/config.ts` | Konfigurationsdatei (opencode-Format) |
| `src/prefs.ts` | gemerkte Einstellungen wie Farbschema und Sprache (`~/.kodo/ui.json`) |
| `src/policy.ts` | Admin-Freigabeliste: laden, absichern, jede Anfrage prüfen, HTTP-Sperre |
| `src/safety.ts` | Projektgrenze, Dateien mit Zugangsdaten, sichere Anzeige |
| `src/temp.ts` | vorübergehende Ordner, die beim Beenden immer verschwinden |
| `src/skills.ts` | Skills finden, lesen, anlegen |
| `src/agent/subagents.ts`, `subagent-files.ts`, `subagent-loop.ts` | Sub-Agenten: starten, Definitionen, Ablauf |
| `src/youtrack.ts`, `src/youtrack-setup.ts`, `src/ticket-id.ts` | Tickets lesen, Einrichtung, Ticket-Nummern und Links |
| `src/format.ts` | Formatierer finden |
| `src/permissions.ts`, `src/command-families.ts` | Befehlsregeln; welche Optionen bekannter Programme harmlos sind |
| `src/limited.ts` | bricht Suchen ab, die sonst nie fertig würden |
| `src/exec.ts` | Shell-Befehle mit Timeout für alle Kindprozesse |
| `src/git.ts`, `src/diff.ts` | Dateiliste, `/undo` für Befehle, `/diff`, `/commit`, Vorschau |
| `src/dataflow.ts` | Datenfluss-Protokoll (was geht wohin) |
| `src/agent.ts`, `src/agent/` | Agent: Unterhaltung und Schleife; im Ordner Anfragen, Tool-Ausführung, Freigaben, Aufgabenliste, Fortschritt, `/undo`, Kosten |
| `src/providers/` | `anthropic.ts`, `openai.ts` – Streaming + Übersetzung des Verlaufs; `resolve.ts` – Anbieterwahl; `types.ts` – gemeinsame Schnittstelle |
| `src/tools.ts` | Tool-Definitionen (JSON-Schema + zod-Validierung) |
| `src/session.ts` | Sitzungen speichern/laden |
| `test/mock-server.ts`, `test/mock-openai.ts` | Mocks der Claude- bzw. OpenAI-API für Offline-Tests (`mock-openai` kann auch Effort-Ablehnung und „Kontext voll“ simulieren) |
| `test/markdown-demo.ts` | streamt Beispiel-Markdown durch den Renderer (`node test/markdown-demo.ts`) |

**Neues Tool hinzufügen:** in `src/tools.ts` ein Objekt mit `tool({...})` anlegen (zod-Schema, API-`spec`, `run`, `describe`, `mutating`) und in `ALL_TOOLS` aufnehmen.

## Offline-Test

```bash
node test/mock-server.ts &
ANTHROPIC_BASE_URL=http://127.0.0.1:4011 ANTHROPIC_API_KEY=test kodo run --yolo "test"
```
