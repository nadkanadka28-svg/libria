# LIBRIA

Englische Bücher und wissenschaftliche Studien lesen, unbekannte Wörter antippen, übersetzen, vorlesen lassen und sammeln. Die App läuft im Browser, auf Handy und Boox-Reader, ohne Benutzerkonto. Bücher, Wörter und Einstellungen bleiben auf dem jeweiligen Gerät.

---

## Teil 1: App auf GitHub Pages veröffentlichen (einmalig, ca. 10–15 Minuten)

### 1. GitHub-Konto anlegen
1. Öffnen Sie <https://github.com/signup> und registrieren Sie sich (kostenlos).
2. Wählen Sie einen Benutzernamen. Er wird Teil der App-Adresse, z. B. `https://BENUTZERNAME.github.io/libria/`.

### 2. Repository (Projektordner) anlegen
1. Oben rechts auf **+** → **New repository**.
2. **Repository name:** `libria`
3. **Public** auswählen. Die kostenlose Veröffentlichung über GitHub Pages erfordert ein öffentliches Repository. Öffentlich ist nur das Programm; Ihre Bücher und Wörter liegen nie auf GitHub.
4. **Create repository** klicken.

### 3. Dateien hochladen
1. Im neuen Repository auf den Link **uploading an existing file** klicken (oder **Add file → Upload files**).
2. Öffnen Sie am PC den Ordner `libria` und **markieren Sie alles darin** (Strg + A): die Ordner `css`, `deepl-proxy`, `dict`, `icons`, `js` sowie die Dateien `index.html`, `manifest.webmanifest`, `sw.js`, `README.md`.
3. Alles zusammen in das Upload-Feld im Browser ziehen. Bitte den **Inhalt** des Ordners hochladen, nicht den Ordner `libria` selbst.
4. Warten, bis alle Dateien aufgelistet sind (das Wörterbuch hat ca. 37 MB), dann unten **Commit changes** klicken.

### 4. GitHub Pages einschalten
1. Im Repository auf **Settings** → links **Pages**.
2. Unter **Build and deployment → Source:** „Deploy from a branch“.
3. **Branch:** `main`, Ordner `/ (root)` → **Save**.
4. Nach 1–3 Minuten erscheint oben die Adresse: `https://BENUTZERNAME.github.io/libria/`

---

## Teil 2: Auf den Geräten einrichten

### Handy (Android)
1. Die Adresse in **Chrome** öffnen.
2. Menü (⋮) → **App installieren** bzw. **Zum Startbildschirm hinzufügen**.
3. In der App: **Einstellungen → Offline-Wörterbuch → Wörterbuch komplett offline speichern** (einmalig, ca. 37 MB, am besten im WLAN).

### Boox Go 10.3
1. **Google Play aktivieren**, falls noch nicht geschehen (in den Boox-Einstellungen, je nach Firmware unter *Apps* bzw. *Weitere Einstellungen*).
2. Aus Google Play **Chrome** installieren.
3. Für das Vorlesen: Aus Google Play **„Sprachausgabe von Google“** (*Speech Services by Google*) installieren. Dann in den Android-Einstellungen unter *Sprachausgabe / Text-to-Speech* diese als Standard wählen und die **englische Stimme herunterladen**.
4. Die App-Adresse in Chrome öffnen → ⋮ → **App installieren**.
5. In der App: **Einstellungen → E-Ink-Modus** einschalten und das **Wörterbuch offline speichern**.
6. Tipp: In der Boox-Anzeigeoptimierung für Chrome bzw. die App einen Aktualisierungsmodus wählen, der für Text gedacht ist (z. B. „Normal“ oder „Balanced“).

### Wörter zwischen Handy und Boox abgleichen
Es gibt keinen automatischen Abgleich (kein Konto). So geht es von Hand:
1. Gerät A: **Einstellungen → Sicherung speichern** → Datei landet in „Downloads“.
2. Datei auf Gerät B bringen (z. B. per E-Mail an sich selbst, Google Drive, USB).
3. Gerät B: **Einstellungen → Sicherung importieren**. Beide Stände werden zusammengeführt.

---

## Teil 3 (optional): DeepL für bessere Satzübersetzungen

Ohne Einrichtung nutzt die App **MyMemory** (kostenlos, ca. 5.000 Zeichen pro Tag; mit hinterlegter E-Mail ca. 50.000). DeepL übersetzt meist besser, erlaubt aber aus Sicherheitsgründen keine Anfragen direkt aus Web-Apps. Deshalb braucht es einen kleinen Weiterleitungsdienst bei Cloudflare (kostenlos).

### 1. DeepL-API-Schlüssel
1. Auf <https://www.deepl.com/pro-api> den Tarif **DeepL API Free** wählen und registrieren. DeepL verlangt dabei ggf. eine Kreditkarte zur Identitätsprüfung, auch beim kostenlosen Tarif.
2. Im DeepL-Konto unter **API Keys** den Schlüssel kopieren (endet bei Free auf `:fx`).

### 2. Cloudflare Worker anlegen
1. Auf <https://dash.cloudflare.com/sign-up> ein kostenloses Konto anlegen.
2. Links **Workers & Pages** → **Create** → **Create Worker** (Vorlage „Hello World“) → Namen vergeben, z. B. `libria-deepl` → **Deploy**.
3. **Edit code** → den gesamten Inhalt durch die Datei [`deepl-proxy/worker.js`](deepl-proxy/worker.js) ersetzen → **Deploy**.
4. Zurück zum Worker → **Settings → Variables and Secrets** → **Add**:
   - `DEEPL_KEY`, Typ **Secret**: Ihr DeepL-Schlüssel
   - `APP_SECRET`, Typ **Secret**: ein selbst gewähltes, langes Passwort
   - `ALLOWED_ORIGIN`, Typ **Text**: `https://BENUTZERNAME.github.io` (ohne `/libria` und ohne `/` am Ende)
5. Speichern bzw. **Deploy**. Die Worker-Adresse steht oben, z. B. `https://libria-deepl.IHRNAME.workers.dev`.

### 3. In der App eintragen
**Einstellungen → Online-Übersetzung → Dienst: DeepL** → Proxy-Adresse und App-Passwort eintragen → **Verbindung testen**.
Das App-Passwort ist nicht in der Sicherungsdatei enthalten und muss auf jedem Gerät einmal eingetragen werden.

---

## Bedienung in Kürze

| Aktion | So geht's |
|---|---|
| Blättern | Rechts/links tippen, wischen oder die Pfeile unten |
| Wort nachschlagen | Wort antippen. Es wird automatisch als **Neu** gemerkt |
| Wendung nachschlagen (z. B. *give up*) | Erstes Wort antippen → **+ nächstes Wort** |
| Markierung ändern | Im Popup: Neu / Lerne ich / Kenne ich / Entfernen |
| Satz vorlesen / übersetzen | Im Popup unter „Satz“ |
| Ab einer Stelle vorlesen | Wort antippen → **▶ Ab hier vorlesen** |
| PDF im Original-Layout | Knopf **Original-PDF** (mit **+ / −** zoomen) |
| Online-Übersetzung pro Dokument | Knopf **Online: an/aus** in der Leseansicht |
| Fachbegriffe | Reiter **Glossar**, eigene Übersetzungen haben Vorrang |
| Vokabeln exportieren | Reiter **Wörter → Export CSV / Export für Anki** |

**Markierungen:** Auf dem Handy farbig (kräftig = neu, hell = lerne ich). Im E-Ink-Modus gepunktet unterstrichen = neu, durchgezogen = lerne ich.

---

## Grenzen und Hinweise

- **Kopiergeschützte E-Books (DRM)** von Kindle, Tolino usw. lassen sich nicht öffnen.
- **Eingescannte PDFs** ohne Textebene müssen vorher per Texterkennung (OCR) umgewandelt werden, z. B. mit Adobe Acrobat oder OCRmyPDF.
- **Lesemodus bei PDFs:** Zweispaltiger Text, Silbentrennung sowie Kopf- und Fußzeilen werden automatisch behandelt. Tabellen, Formeln und Abbildungen besser in der **Original-PDF-Ansicht** lesen. Wortmarkierungen werden nur im Lesemodus angezeigt.
- **Datenschutz:** Wörterbuch, Vorlesen und Markierungen funktionieren lokal. Nur bei **Online übersetzen** wird Text an MyMemory bzw. DeepL gesendet, und bei der **Aufnahme**-Funktion wird das einzelne Wort an dictionaryapi.dev gesendet. Interne oder vertrauliche Dokumente (z. B. unveröffentlichte Manuskripte, Dokumente mit Patientendaten) bitte nicht online übersetzen lassen.
- **Speicher:** Bücher liegen im Browser-Speicher des Geräts. Wenn Sie die Browserdaten von Chrome löschen, sind Bücher und Wörter auf diesem Gerät weg. Deshalb regelmäßig **Sicherung speichern**.
- **Aktualisieren:** Geänderte Dateien einfach erneut auf GitHub hochladen. Die App lädt die neue Version beim nächsten Öffnen mit Internet.

## Quellen und Lizenzen
- Wörterbuch: FreeDict English–German 1.9-fd1, basierend auf dem Wörterbuch der TU Chemnitz (dict.tu-chemnitz.de), Lizenz GPL 2 (siehe `dict/LICENSE-FreeDict-GPL2.txt`). Für die App gekürzt (max. 5 Einträge pro Stichwort, Wendungen bis 3 Wörter).
- PDF.js (Mozilla, Apache 2.0) und JSZip (MIT), geladen von cdnjs und danach offline gespeichert.
