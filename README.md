# Terp Ladder (web app)

Custom heat curves for the Puffco Proxy (and Peak Pro), in your browser.
**Created by TeejTimes & 906grown.** Unofficial tool - never leave a device heating unattended.

Works in **Chrome on Android**, and **Chrome or Edge on Windows, Mac and Linux**.
iPhone: use the free **Bluefy** browser (Safari can't do Bluetooth).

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
1. On github.com, create a new public repository, e.g. `heat-seeker`.
2. Upload every file in this folder (keep the `icons` folder; the `test` folder is optional).
3. Repository **Settings → Pages → Build and deployment**: Source = *Deploy from a branch*,
   Branch = `main`, folder = `/ (root)` → Save.
4. After a minute it's live at `https://<your-github-name>.github.io/heat-seeker/`.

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
`sim.js` (demo Proxy), `sw.js` + `manifest.webmanifest` + `icons/` (install to home screen / offline).
`test/run.mjs` runs a full session against the demo Proxy with Node.js: `node test/run.mjs`.

When you change files, bump `VERSION` in `sw.js` so installed copies update.
