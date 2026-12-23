# KODO installieren

KODO ist ein Coding-Agent fürs Terminal. Er liest und ändert Dateien in deinem Projekt, führt nach Rückfrage Befehle aus und nutzt dafür die KI, die eingerichtet ist.

- [Für Kollegen](#für-kollegen): installieren und loslegen
- [Für den Admin](#für-den-admin): Paket verteilen, Freigabeliste einrichten
- [Wenn etwas nicht klappt](#wenn-etwas-nicht-klappt)

> **Stand:** frühe Version. Getestet auf dem Mac mit Node 20, 22, 24 und 26, außerdem unter Linux. Windows geht nur über WSL und ist ungetestet.

## Für Kollegen

**Du brauchst:** Node.js ab Version 20.3, die Datei `kodo-<version>.tgz` und deinen eigenen API-Key.

### 1. Installieren

Node prüfen (fehlt es: <https://nodejs.org>):

```bash
node --version
```

Ubuntu und Debian bringen oft ein zu altes Node mit (Ubuntu 24.04 zum Beispiel 18). Dann hilft [nvm](https://github.com/nvm-sh/nvm): `nvm install 24`.

KODO installieren, im Ordner mit der Datei. `<version>` durch die Zahl im Dateinamen ersetzen:

```bash
npm install -g ./kodo-<version>.tgz
```

### 2. Einrichten

```bash
kodo setup
```

- **Hat der Admin eine Freigabeliste eingerichtet?** Dann fragt KODO nur nach deinem API-Key.
- **Sonst** wähle „Firmen-Server“ und gib Name, Adresse und Key ein. Die Adresse bekommst du vom Admin. KODO zeigt dann die Modelle zur Auswahl.

Der Key ist beim Eintippen verdeckt und steht danach in `~/.kodo/config.json`, die nur du lesen kannst. Teile ihn mit niemandem, auch nicht im Chat.

**Einstellungen von Hand ändern:** Nach der Einrichtung öffnest du die `config.json` auf dem Mac so:

```bash
open -e ~/.kodo/config.json
```

Unter Linux:

```bash
nano ~/.kodo/config.json
```

Speichern und KODO neu starten, dann gelten die Änderungen.

Prüfen, ob alles klappt:

```bash
kodo doctor
```

Bei Problemen steht darunter, was zu tun ist. Die Ausgabe enthält keinen Key, du kannst sie also an den Admin schicken.

**YouTrack anbinden (freiwillig):** In KODO `/youtrack` eingeben, dann Adresse und Token. Den Token legst du in YouTrack an: auf dein Bild klicken → *Profile* → *Account Security* → *New token*, Service „YouTrack“. Kopiere ihn gleich, YouTrack zeigt ihn nur einmal. KODO liest damit nur; der Token selbst hat aber alle deine Rechte in YouTrack, behandle ihn also wie ein Passwort. Danach genügt zum Beispiel „Lies ABC-123 und setze es um“.

### 3. Loslegen

```bash
cd ~/mein-projekt
kodo
```

Fang mit einer Frage an, die nichts ändert: „Erkläre mir, wie dieses Projekt aufgebaut ist.“

| Das solltest du kennen | |
|---|---|
| `/help` | Übersicht aller Befehle, `/help-all` mit Beschreibung |
| Tab | Plan-Modus: KODO liest nur und ändert nichts |
| `y`, `a`, `n` + Enter | Rückfrage beantworten: ja, immer, nein. Auch mit ↑ ↓ wählbar. Bei Befehlen wie `npm test` gibt es auch `d`: dauerhaft merken |
| Esc | bricht die laufende Antwort ab |
| `@datei` | hängt eine Datei an deine Nachricht an |
| Text mit der Maus markieren | kopiert ihn sofort, unten erscheint „✓ Kopiert“ |
| Weiterschreiben, während KODO arbeitet | greift ein: KODO liest es nach dem laufenden Schritt |
| `/undo` | macht die Dateiänderungen der letzten Antwort rückgängig |
| `/datenfluss` | zeigt, was an welchen Dienst ging |

### Bitte beachten

- **Lies, was du freigibst.** Vor jeder Änderung und jedem Befehl zeigt KODO, was passieren soll. Ein freigegebener Befehl läuft mit deinen Rechten.
- **`/yolo` schaltet diese Rückfragen ab.** Nutze es nur in Projekten, die in Git gesichert sind.
- **Dein Code geht an den KI-Server:** alles, was du schreibst, anhängst oder was KODO dafür liest. Dateien wie `.env` gibt KODO nur nach ausdrücklicher Freigabe weiter. Ein Passwort mitten im Quellcode erkennt es nicht.
- **Prüfe die Ergebnisse**, bevor du sie übernimmst. Die KI macht Fehler.

### Aktualisieren und entfernen

Aktualisieren: die neue Datei genauso installieren wie beim ersten Mal und KODO neu starten. Einstellungen und Key bleiben erhalten. Welche Version du hast, zeigt:

```bash
kodo --version
```

Entfernen:

```bash
npm uninstall -g kodo
```

Einstellungen und API-Key liegen dann noch in `~/.kodo`. Lösche den Ordner, wenn du sie nicht mehr brauchst.

## Für den Admin

### 1. Paket bauen

Im Quellordner, mit Node ab 22.18. Danach die entstandene Datei `kodo-<version>.tgz` verteilen:

```bash
npm ci
npm test
npm pack
```

Mit Docker lässt sich alles auch unter Linux prüfen, mit Node 20, 22 und 24. Das dauert etwa eine Minute:

```bash
test/linux.sh
```

Das Paket enthält keinen API-Key und keine Einstellungen. Die drei Bibliotheken, die KODO braucht (`@anthropic-ai/sdk`, `openai`, `zod`), liegen mit im Paket, genau in den getesteten Versionen. Bei der Installation wird deshalb nichts aus dem Internet geladen.

### 2. Freigabeliste einrichten

Ohne Freigabeliste kann jeder Nutzer einen eigenen Anbieter eintragen. Mit ihr nutzt KODO nur die Anbieter, Adressen und Modelle, die darin stehen.

| System | Pfad |
|---|---|
| macOS | `/Library/Application Support/kodo/policy.json` |
| Linux | `/etc/kodo/policy.json` |

Inhalt, mit euren Werten:

```json
{
  "providers": {
    "firma": {
      "name": "Firmen-KI",
      "type": "openai-compatible",
      "baseURL": "https://ki.example.com/v1",
      "models": {
        "modell-a": { "limit": { "context": 400000 } }
      }
    }
  },
  "defaultModel": "firma/modell-a",
  "allowSessionStorage": false,
  "allowHistory": false,
  "denyCommands": ["git push *"],
  "allowAgents": false,
  "youtrack": { "url": "https://youtrack.example.com", "projects": ["ABC", "DEF"] },
  "latestVersion": "0.13.0",
  "updateInfo": "Neues Paket im Teamordner."
}
```

- **`baseURL`**: die Adresse ohne `/chat/completions`, sonst genau so, wie der Server sie erwartet (mit `/v1`, `/api` …). Nur `https`.
- **`limit.context`**: Größe des Kontextfensters in Tokens. Ohne Angabe fasst KODO lange Unterhaltungen erst zusammen, wenn der Server „voll“ meldet. Ein kleinerer Wert entlastet den Server, denn KODO schickt bei jedem Schritt die ganze Unterhaltung mit; dafür fasst es früher zusammen.
- **`allowSessionStorage`, `allowHistory`**: Dürfen Nutzer Unterhaltungen und Eingaben auf ihrem Rechner speichern?
- **`denyCommands`**: Befehle, die KODO nie ausführt, auch nicht mit `/yolo`.
- **`allowAgents`** (freiwillig): `false` sperrt Sub-Agenten für alle. Sie schicken bis zu vier Anfragen gleichzeitig an euren KI-Server. Ohne den Eintrag kann sie jeder mit `/agents on` für sich einschalten. Versionen vor 0.13.0 kennen ihn nicht und beachten ihn deshalb nicht.
- **`youtrack`** (freiwillig): Aus diesem YouTrack darf KODO Tickets lesen, mit `projects` nur aus diesen Projekten. Fehlt der Eintrag, ist YouTrack gesperrt. Bedenkt dabei: Was KODO liest, geht an euren KI-Server, auch Namen und Kommentare.

- **`latestVersion`, `updateInfo`** (freiwillig): Wer eine ältere Version hat, sieht beim Start einen Hinweis mit diesem Text. KODO fragt dafür keinen Server.

Die Datei muss root gehören und darf für andere nicht beschreibbar sein, sonst startet KODO nicht. Auf macOS, im Ordner mit deiner `policy.json`:

```bash
sudo mkdir -p "/Library/Application Support/kodo"
sudo cp policy.json "/Library/Application Support/kodo/policy.json"
sudo chown -R root:wheel "/Library/Application Support/kodo"
sudo chmod 755 "/Library/Application Support/kodo"
sudo chmod 644 "/Library/Application Support/kodo/policy.json"
```

Auf Linux:

```bash
sudo mkdir -p /etc/kodo
sudo cp policy.json /etc/kodo/policy.json
sudo chown -R root:root /etc/kodo
sudo chmod 755 /etc/kodo
sudo chmod 644 /etc/kodo/policy.json
```

Die Rechte sind wichtig: Kann ein Nutzer die Datei nicht lesen, startet KODO bei ihm nicht, statt ohne Freigabeliste weiterzumachen. Für viele Rechner eignet sich eure Geräteverwaltung (MDM).

Prüfen: `kodo` starten und `/richtlinie` eingeben. Dort muss „Admin-Richtlinie aktiv“ mit diesem Pfad stehen, darunter auch, ob Sub-Agenten freigegeben sind.

### 3. Was die Freigabeliste nicht leistet

- Sie steuert nur KODO. Befehle wie `curl`, die ein Nutzer freigibt, und andere Programme erfasst sie nicht. Wirklich durchsetzen lässt sich das nur im Netzwerk (Firewall oder Proxy).
- `denyCommands` schützt vor Versehen, ist aber **keine Sandbox**. Ein Skript kann mehr tun, als sein Aufruf zeigt.
- Ob der KI-Anbieter Daten speichert oder fürs Training nutzt, regeln seine Bedingungen. Das muss die Firma selbst prüfen.

KODO selbst sendet keine Telemetrie und spricht nur mit dem eingerichteten KI-Server.

### 4. Vor dem Verteilen testen

Mit einem Test-Projekt in Git und dem echten Server:

- [ ] `kodo setup` nimmt den Key an, und `kodo doctor` meldet kein Problem
- [ ] Eine einfache Frage wird beantwortet
- [ ] „Lies die README und fasse sie zusammen“: KODO liest die Datei wirklich
- [ ] „Lege eine Datei test.txt mit dem Text Hallo an“: Rückfrage erscheint, Datei entsteht, `/undo` entfernt sie
- [ ] „Führe git status aus“: Rückfrage erscheint, Ausgabe stimmt
- [ ] Ein Auftrag mit mehreren Schritten: Rechts erscheinen AUFGABEN nach Phasen. Steht dort FORTSCHRITT, führt euer Modell keine eigene Liste; KODO zählt dann selbst mit
- [ ] Ein nicht freigegebenes Modell (`/model anderes-modell`) wird abgelehnt
- [ ] `/datenfluss` zeigt nur euren Server, mit YouTrack auch diesen
- [ ] Mit YouTrack: `/youtrack` zeigt deine offenen Tickets, und ein Ticket mit Kommentaren wird richtig zusammengefasst
- [ ] Bei Bedarf: ein Bild anhängen; `/agents on` ausprobieren (bis zu vier Anfragen gleichzeitig) oder prüfen, dass es gesperrt ist

Danach mit zwei, drei Kollegen beginnen und erst dann breiter verteilen.

## Wenn etwas nicht klappt

Als Erstes immer `kodo doctor` ausführen.

| Meldung oder Problem | Lösung |
|---|---|
| „KODO braucht Node ab Version 20.3“ | Neueres Node installieren, siehe [Installieren](#1-installieren) |
| `EACCES` bei der Installation | npm darf nicht in den Systemordner schreiben. Node über Homebrew oder nvm installieren, dann geht es ohne `sudo`. |
| `kodo: command not found` | Neues Terminal öffnen. Hilft das nicht: Der Ordner `bin` unter dem Pfad, den `npm prefix -g` zeigt, fehlt im `PATH`. |
| Noch kein Modell eingerichtet | `kodo setup` ausführen |
| Der Server hat den Key abgelehnt | Key neu kopieren oder beim Admin einen neuen holen, dann `kodo setup` |
| YouTrack lehnt den Token ab | In YouTrack einen neuen Token anlegen, dann `/youtrack setup` |
| Unter … antwortet kein YouTrack | Adresse aus dem Browser kopieren, am einfachsten den Link zu einem Ticket, dann `/youtrack setup` |
| `/youtrack` zeigt keine Tickets | Es sucht mit `for: me #Unresolved`. Heißt das Feld für den Bearbeiter bei euch anders, selbst suchen: `/youtrack project: ABC #Unresolved` |
| Modell nicht verfügbar | Der Server ist nicht erreichbar oder kennt das Modell nicht. VPN prüfen. KODO wechselt absichtlich nicht auf ein anderes Modell. |
| Fehler mit Zertifikat (`self-signed certificate` …) | Die Firma nutzt ein eigenes Zertifikat. Vor dem Start: `export NODE_EXTRA_CA_CERTS=/pfad/zum/zertifikat.pem` |
| Admin-Richtlinie ist nicht vor Änderungen geschützt oder kann nicht gelesen werden | Besitzer und Rechte von Ordner und Datei wie oben setzen (Admin) |
| „kodo ist abgestürzt“ | Bitte die angezeigten Zeilen weitergeben, mit dem, was du zuletzt getan hast. Danach KODO neu starten |
| „braucht lange, noch nichts angekommen“ | Der KI-Server ist langsam oder überlastet. Warten oder mit Esc abbrechen |
| „ist kein Projekt, sondern dein persönlicher Ordner“ | KODO beenden, mit `cd` in den Projektordner wechseln und neu starten |
| Anzeige ist durcheinander | Strg+L zeichnet neu |
| Seitenleiste mit den Schritten fehlt | Strg+B blendet sie ein. Das Fenster braucht mindestens 80 Spalten. |
| Markierter Text landet nicht in der Zwischenablage | `/doctor` sagt, was fehlt, unter Linux meist `xclip` oder `wl-clipboard`. Es geht auch ohne: beim Markieren Umschalt (auf dem Mac Option, je nach Terminal Fn) halten und normal kopieren |

Mehr zu allen Funktionen steht in der [README](README.md).
