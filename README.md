# TTV Radar 🥷

Live-Radar für Twitch-Streamer: zeigt, wer gerade live ist, und loggt rund um die Uhr Streams, Zuschauer und Raids. Live unter https://ttv-radar.netlify.app

## Funktionen

- **Login mit Twitch.** Jeder Account hat eine eigene Liste mit eigenen Favoriten und Ausgeblendeten, synchron auf allen Geräten.
- **Gefolgte Kanäle** werden beim Login automatisch übernommen. Später gefolgte holst du unter Einstellungen nach.
- **Enhancer-Import:** Angeheftete Streamer aus einem Enhancer-Backup werden zu ★-Favoriten.
- **Seitenleiste mit Live, Offline und Ausgeblendet.** Ein Klick auf einen Live-Kanal zeigt ihn rechts als Karte mit laufendem Stream.
- **Pro Karte:** 🎲 öffnet den Stream auf twitch.tv (Punkte sammeln), 💬 blendet den Twitch-Chat unter dem Stream ein, 🪙 öffnet den Pop-out-Chat zum Einlösen von Kanalpunkten.
- **★ Favoriten** stehen immer oben, **👁 Ausblenden** schiebt Kanäle in eine eigene Kategorie.
- **24/7-Logger:** Eine Netlify Scheduled Function prüft alle 2 Minuten alle Streamer, ohne feste Obergrenze. Pro Lauf sind es so viele, wie in rund 20 s gehen, die am längsten nicht geprüften zuerst.
- **Raids:** Eingehende Raids kommen aus dem Twitch-Chat (IRC), ausgehende über Twitch EventSub. Beides wird nur erfasst, solange die Seite irgendwo offen ist.

## Struktur

```
public/index.html            Seite (HTML/CSS/JS in einer Datei)
public/favicon.svg …         Icons und Manifest
netlify/functions/api.mts    API: /api/state, /api/list, /api/prefs, /api/raid, /api/refresh
netlify/functions/poll.mts   24/7-Logger (Cron */2)
netlify/lib/radar.mts        DecAPI-Abfrage, Logging, Speicher (Netlify Blobs)
```

## Konfiguration (Netlify-Umgebungsvariablen)

| Variable | Zweck |
|---|---|
| `ALLOWED_LOGINS` | Besitzer-Account (erster Eintrag). Der Sync-Schlüssel öffnet dessen Liste, alte Daten werden dorthin migriert. |
| `SYNC_KEY` | Optionaler Notfall-Zugang ohne Twitch-Login |

Twitch-App (dev.twitch.tv): Client-Typ „Public“, Redirect-URL `https://ttv-radar.netlify.app/`. Die Client-ID steht in `public/index.html`.

## Datenquellen

- [DecAPI](https://decapi.me) (inoffiziell) für Live-Status, Zuschauer, Titel, Spiel und Avatar
- Twitch Helix API (mit Login) für Account, gefolgte Kanäle und EventSub
- Twitch IRC (anonym) für eingehende Raids
