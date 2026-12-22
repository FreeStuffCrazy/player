<h1 align="center"><img src="assets/readme-banner.svg" alt="FreeStuffCrazy Player" width="560"></h1>

Watch your Plex or Jellyfin library in a Tesla browser. A passenger can use it while the car is moving! Tesla support depends on the car's browser version, and its cellular connection can be slow. See the [FAQ](FAQ.md) for known issues.

The FreeStuffCrazy Player is open source and can be self hosted.

New to media servers? [Getting started with Jellyfin](GETTING_STARTED_WITH_JELLYFIN.md) walks a beginner through installing Jellyfin, downloading free movies from the Internet Archive, and watching them in a browser.

## What it looks like

<p align="center"><img src="images/screenshots/movies.jpg" alt="The movie library: Recently Added and a poster grid" width="720"></p>

| Music by artist | Music by album |
| --- | --- |
| <img src="images/screenshots/music-artists.jpg" alt="The music library on the Artists tab, next to Albums, Tracks and Genres" width="400"> | <img src="images/screenshots/music-albums.jpg" alt="The music library on the Albums tab" width="400"> |

| Playing a film (Big Buck Bunny, CC BY 3.0, Blender Foundation) | Playing music |
| --- | --- |
| <img src="images/screenshots/film-playing.jpg" alt="A film playing with its controls" width="400"> | <img src="images/screenshots/music-playing.jpg" alt="The music screen with the cover and the play queue" width="400"> |
| **Music kept playing while you browse** | |
| <img src="images/screenshots/music-minimized.jpg" alt="The music library with a minimized player bar along the bottom" width="400"> | |

## Try the hosted player before you self host

Open **<https://player.freestuffcrazy.com>**, choose Plex, Jellyfin or Emby, and sign in. Nothing is installed in the car, and your media stays on your server. The hosted version comes from extra server capacity at [FreeStuffCrazy.com](https://freestuffcrazy.com) and is subject to change without notice. A Tesla's cellular connection can be slow; tethering to your phone has worked better for us ([FAQ](FAQ.md#video-is-slow-or-keeps-buffering-in-a-tesla)).

- **Plex:** Sign in with the code or QR code. The account can own the server, have it shared, or be a Home profile. Turn on **Remote Access** in Plex so the hosted player can reach it; Plex's relay limits video quality.
- **Jellyfin with a public HTTPS address:** Enter it (such as `https://jellyfin.example.com`), then sign in with Quick Connect or your username and password. Plain HTTP and private addresses are refused.
- **Jellyfin without a public address:** Install the [FreeStuffCrazy Player Connector](https://github.com/FreeStuffCrazy/jellyfin-plugin-freestuffcrazy), restart Jellyfin, and link it from the plugin's page in the dashboard. Enter the server name shown there into the hosted player. No port forwarding is needed; streams are limited to about 2 Mbps.
- **Emby with a public HTTPS address:** Enter it (such as `https://emby.example.com`), then sign in with your username and password. Plain HTTP and private addresses are refused. The connector plugin is for Jellyfin only.

## Run your own player

You need Docker with Compose, a Plex, Jellyfin or Emby server the machine can reach, and an HTTPS address. The included setup runs the player with Caddy, which provides HTTPS.

1. Copy `.env.example` to `.env` and `config.example.json` to `config.json`.
2. Edit `.env`: set `APP_ORIGIN` to your HTTPS address, replace `SESSION_SECRET=changeme` with a random secret, and add a media server: `PLEX_EMAIL` (the owner's email; the first sign-in links the server) or `JELLYFIN_URL`. See [.env.example](.env.example) for optional settings.
3. Follow the [deployment guide](DEPLOYMENT.md) to choose a domain or IP address, then start:

   ```sh
   chmod 600 .env
   docker compose up --build -d
   ```

4. Open `APP_ORIGIN` and sign in. If it won't start, run `docker compose logs -f caddy freestuffcrazy-player`.

A domain is easiest. A public IP can use a browser-trusted certificate ([setup](DEPLOYMENT.md#public-ip-address)). A private LAN IP uses a local CA that Tesla browsers cannot trust. Keep `.env` private and never commit it.

## Playback help

In a Tesla, Canvas playback is the default. It needs HTTPS and is what lets a passenger watch while the car moves. Quality can be Auto, Ultra, High, Medium, or Low; if video keeps buffering in a Tesla, pick a lower one and see the [FAQ](FAQ.md#video-is-slow-or-keeps-buffering-in-a-tesla).

The player has been tested on iOS (Safari on an iPhone), in the car and in desktop browsers. The CC button in the player bar turns captions on or off. The [FAQ](FAQ.md) also covers captions, sound and steering wheel issues.

## Playing on the rear screen

A Tesla's rear screen is a video screen of its own. Both screens can run the player: they can play different things, or be **linked** so that the front screen picks what the rear one shows (see [Controlling the rear screen from the front](#controlling-the-rear-screen-from-the-front)). Getting the player onto the rear screen takes a few steps, and the car must be in **Park** to start it. Once it is running, it keeps working.

1. On the rear screen, switch to anything **except Theater**.
2. On the front screen, open the browser and go to `player.freestuffcrazy.com` (or your own hosted player).
3. Sign in with your media server.
4. Tap the **full screen** button at the top right.
5. Click through the YouTube screen that appears.
6. Wait until the player interface shows on the front screen.
7. On the rear screen, switch to the **Theater** tab. The player interface should now show there too.
8. Sign in on the rear screen as well, with the same profile as the front, then choose a title and press Play.

Follow the order: the rear screen has to be off Theater until the player is up on the front. If it stays blank, move it off Theater, repeat steps 4 to 6 on the front, then switch back to Theater. If you sign out or the front screen reloads, put the car back in Park and start again.

### Controlling the rear screen from the front

Once both screens are signed in as the same profile, the front screen can play on the rear one without anyone touching it. The driver (in Park) or a front passenger picks the video, and the rear screen shows it.

1. On the front screen, tap the **Link** button (a chain icon) at the top of the browse page or the player.
2. Choose the rear screen from the list. With only one other screen, Link just turns it on.
3. The rear screen shows a waiting page. Choose a title on the front and press Play, and the rear screen plays it too, at the same place.
4. Pause, play, skipping and scrubbing on the front follow on the rear, and so does the next episode. The rear screen's own controls are off while it is linked.

Tap the Link button again to unlink. It can be used from either screen: on the rear screen it reads **Linked** and unlinks from the front. A screen can only be controlled by one screen at a time, and only screens signed in as the same profile appear in the list. If the front screen is closed, the rear one is unlinked within a few seconds. A linked screen uses Canvas playback when it can, which needs HTTPS, so the two stay within a fraction of a second of each other. That matters when only one screen's sound is on: the picture on the other should still match the words.

### A phone or tablet as another screen

The second screen does not have to be the car's rear screen. A phone or tablet can be a screen too: open the player in its browser, sign in with the same profile, and it appears in the Link list next to the rear screen. Link works the same way. It has been tried with Safari on an iPhone.

- **Several screens at once.** One screen can control several, so a front screen can drive the rear screen, a phone and a tablet together, and they all follow it.
- **Start with a tap.** Safari on an iPhone or iPad will not start a video until someone taps. A linked phone shows a **Tap to enable sound** button; tap it once and it carries on in step.
- **How close the sync is.** With Canvas playback (HTTPS) a linked phone keeps within a fraction of a second. Without it, a browser plays the video with its own player, and the sync is looser: it can trail by a second or more.
- **Fullscreen on an iPhone.** Safari cannot make the page fullscreen from a browser tab. The Fullscreen button says how: add the player to your Home Screen (Share, then Add to Home Screen) and open it from there. It then runs as an app with no browser around it.

## Live TV

If your Jellyfin, Emby or Plex server has Live TV set up (a tuner or an M3U playlist, with guide data), the browse page gets a **Live TV** tab: a channel guide you can search, a program's details, and **Watch live**. The player streams the channel through your server, so its own tuners and transcoding do the work, and it lets the tuner go when you leave or change channel.

- **What your server needs:** Live TV turned on, with channels, and the viewer allowed to watch it. Emby needs Emby Premiere for Live TV. A guide only shows if your server has guide data loaded.
- **Plex:** with a DVR set up, the tab lists the DVR's channels and its guide, and a channel plays through Plex's own transcoder. A channel that no device of the DVR can tune says so, and can be tried again.
- **Not included yet:** recordings and timers.
- **Through the connector plugin:** a Jellyfin server reached through the connector needs the plugin version that forwards the Live TV requests.

## For developers

Use Node.js 24: run `npm ci`, configure `.env`, run `npm start`, and open `http://localhost:3000`. Run `npm test` to check changes. See [plugin development](PLUGIN_DEVELOPMENT.md) and [contributing](CONTRIBUTING.md).

## License and attribution

Original code is [MIT](LICENSE); adapted drive-in code and Mediabunny keep their own licenses (see [third-party notices](THIRD-PARTY-NOTICES.md)).

FreeStuffCrazy Player is a [FreeStuffCrazy](https://freestuffcrazy.com) project. If you publish a modified version, please credit FreeStuffCrazy and link to its site; this is a request, not a license term. The FreeStuffCrazy name and logo are not licensed for use as your own brand.
