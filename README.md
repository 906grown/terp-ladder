# Terp Ladder (web app)

Custom heat curves for the Puffco Proxy (and Peak Pro), in your browser.
**Created by TeejTimes & 906grown.** Unofficial tool - never leave a device heating unattended.

Works in **Chrome on Android**, and **Chrome or Edge on Windows, Mac and Linux**.
iPhone: use the free **Bluefy** browser (Safari can't do Bluetooth).

## Included curves
These come built into the app, and as files in [`curves/`](curves) you can import or remix.
Every one stays within what the heater can actually follow (no climb faster than 3°F per second).

| Curve | Range | Length | Shape |
|---|---|---|---|
| Low to High | 430 → 600°F | 100 s | the original: five even steps up the range |
| Terp Climb | 440 → 585°F | 100 s | low flavor hold, short pause at 480°F, then a build to a hot finish |
| Low-Temp Terpene Savor | 420 → 490°F | 60 s | gentle, continuous climb for maximum flavor |
| Cold Start Accelerator | 400 → 540°F | 70 s | steady climb from the bottom into a short hold |
| Late Bloomer | 460 → 550°F | 60 s | 30 s low plateau, then a steady late ramp |
| Full-Spectrum Marathon | 430 → 600°F | 90 s | slow, uninterrupted climb across the whole range |
| High-Heat Finisher | 510 → 610°F | 60 s | medium-high start, climbs to max, then holds |
| Double-Boost Curve | 470 → 580°F | 80 s | climb, 20 s breather, final push |
| Micro-Creep | 490 → 520°F | 60 s | ultra-subtle 0.5°F/s creep to offset cooling airflow |
| Stair Step | 450 → 600°F | 90 s | four climbs, each followed by a hold |

Make your own: drag points on the graph, then **Save as**. **Share** turns any curve into a link.

## Private testing (nothing goes online)
Browsers allow Bluetooth on `https` sites and on `localhost`, so you can test entirely on your own network.

**On your computer**
1. Double-click `serve.py` (or run `py serve.py`). A window shows two addresses and Chrome/Edge opens
   `http://localhost:8000/` - Bluetooth works there.
2. Close that window when you're done.

**On your Android phone (same Wi-Fi as the computer)** - one-time Chrome setting:
1. On the phone, open Chrome and go to `chrome://flags/#unsafely-treat-insecure-origin-as-secure`
2. Set it to **Enabled**, and in the text box type the phone address the server window shows,
   e.g. `http://192.168.1.50:8000`
3. Tap **Relaunch**. Now open that same address in Chrome - Bluetooth works.
   (If Windows Firewall asks about Python when you start `serve.py`, allow it on **Private networks**.)

Alternative without the flag: USB debugging + `chrome://inspect` → *Port forwarding* `8000 → localhost:8000`,
then open `http://localhost:8000/` on the phone.

The test server sends "don't cache" headers, so a reload always picks up your newest files.

## Put it online later (free, when you're ready to share)
Browsers only allow Bluetooth on secure (https) sites, so host it on GitHub Pages:
1. On github.com, create a new public repository, e.g. `terp-ladder`.
2. Upload every file in this folder (keep the `icons` folder; the `test` folder is optional).
3. Repository **Settings → Pages → Build and deployment**: Source = *Deploy from a branch*,
   Branch = `main`, folder = `/ (root)` → Save.
4. After a minute it's live at `https://<your-github-name>.github.io/terp-ladder/`.

## Install on your phone
1. Open the link in **Chrome** on your phone.
2. Menu (⋮) → **Add to Home screen** (or **Install app**). It now opens like a normal app.
3. First Connect: allow Chrome's **Nearby devices** permission if Android asks.

## Using it with the official Puffco app
The Puffco only talks to one app at a time.
- With **"Let go of the Puffco when I switch apps"** on (default), Terp Ladder releases the
  Puffco ~1.5 s after you switch away (when no session is running), so the Puffco app can connect.
  Come back and it reconnects automatically.
- Going the other way: close the Puffco app (or swipe it away) before pressing Connect here.
- Keep Terp Ladder open during a session; phones may pause background apps.

## Sharing curves between phone and computer
- **Share** makes a link with the curve inside it - open it on the other device to import.
- **Export all / Import** moves your whole library as a file.

## Files
`index.html` (screen), `app.js` (app logic), `puffco.js` (Bluetooth protocol + session runner),
`sim.js` (demo Proxy), `curves/` (preset curve files), `sw.js` + `manifest.webmanifest` + `icons/` (install to home screen / offline).
`test/run.mjs` runs a full session against the demo Proxy with Node.js: `node test/run.mjs`.

When you change files, bump `VERSION` in `sw.js` so installed copies update.

## Community curves

Users can tap **Submit to community** to send a curve privately to the developers (through the feedback form's Formspree inbox). The email includes a line called `entry_for_community_curves_json`.

To approve a curve, add that line to the `curves` list in [`community/curves.json`](community/curves.json) (separate entries with commas) and commit. You can do this from a phone with GitHub's web editor. It shows up under **Community curves** in the app within a minute or two.

Each entry looks like:

```json
{ "name": "Sunday Sipper", "author": "TeejTimes", "notes": "Good on Bold", "vapor": "bold", "points": [[0, 450], [30, 500], [60, 540]] }
```

## Credits

Terp Ladder is an independent project by **TeejTimes & 906grown**. It wouldn't exist without the community work that figured out how Puffco devices talk over Bluetooth. Thanks especially to **puffsn0w** (https://puffsn0w.terpscoops.com), whose open-source Puffco tool inspired this app, and to the PuffcoBLE, puffco-py and puffco-lorax-decode projects.

Terp Ladder is not affiliated with or endorsed by Puffco or puffsn0w. Puffco, Proxy and Peak Pro are trademarks of their respective owners.
