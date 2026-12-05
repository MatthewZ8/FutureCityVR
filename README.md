# FutureCity Toronto 2040 (VR prototype)

A WebXR experience for Meta Quest 2 (works in any desktop browser too).
Judges stand inside real places in Toronto, then press a button to see
the same place in 2040, rebuilt around sustainability. Glowing markers explain
each change.

## The places

| Place | Today | 2040 concept | Real plans it draws on |
|---|---|---|---|
| Nathan Phillips Square | Open concrete plaza | Lawns, shade trees, rain garden, solar canopies | TransformTO (net zero by 2040), green roof bylaw, 40% canopy goal |
| King Street West | Heritage brick blocks on the transit corridor, grey street | Grass track bed, protected bike lane, street trees, pocket plaza, green wall, solar on old roofs | King St Transit Priority Corridor (permanent 2019), TTC zero-emission fleet by 2040, Cycling Network Plan |
| Union Station train shed | Restored shed, mostly diesel GO trains | Electric GO trains, solar glass roof, living columns, bike and scooter hub | Metrolinx GO Expansion (electrification, frequent all-day service) |

**The 2040 images are AI-edited concepts, not official renderings.** Say so in the
pitch; the app says it on screen too. Check the hotspot facts against the
current city and Metrolinx pages before the demo; plans and dates change.

## Urban planner (voice)

Judges can talk to a planner while standing in a place:

- **Quest:** click a thumbstick (or the **Talk** button on the planner panel), speak,
  then pause. The planner stops listening on its own after a short silence.
- **Desktop:** press **V** or **Talk**, or type into the planner box (top right).

Things to say:

| Say | What happens |
|---|---|
| "add trees here", "put in a bike lane", "solar on the roofs", "add a rain garden", "make this street car-free", "more homes", "bees and wildflowers" | Switches to 2040, draws the proposal as a hatched zone on the photo with a numbered pin, explains it (out loud too) and updates the rough impact read-out |
| "go to Union Station", "next place", "back to the map" | Navigation |
| "show 2040", "back to today", "what is this?" | View and description |
| "clear the plan", "help" | Reset, examples |

"here" or "there" puts the proposal **where you are looking**. Otherwise each
place has a preset spot for it in `data/planner.json` (`zones`, as yaw/pitch
corners, measured the same way as hotspots with `?debug`). Edit `interventions` in
the same file to change keywords, replies, policies and impacts. The impact bars
are a rough, made-up scale for discussion, not a model. Say so if asked.

**How speech works.** The Quest Browser doesn't provide working speech recognition
to web pages, so on the headset the planner records the microphone and turns
it into text **on the device** with Whisper (`js/whisper-worker.js`, using
transformers.js). The model (about 40 MB) downloads the first time you're in VR and
the browser caches it after that. Desktop Chrome and Edge use their built-in
speech recognition instead. Before the demo:

1. Open the site on the Quest once over good Wi-Fi, enter VR, press Talk and
   allow the microphone, so the permission is granted and the model is cached.
2. Spoken replies use the browser's text-to-speech when it has one. Turn them off
   with `"speakReplies": false` in `data/planner.json`.

The planner matches keywords, so it needs no API key or server and works the
same every time. It won't answer open-ended questions. An AI language model
could do that, but it needs a small server to keep the API key secret, and
Netlify Drop doesn't run servers.

## Credits and licences

The "now" photos are openly licensed (Wikimedia Commons and Flickr). The licences
require credit, which the app shows under each place (map card, desktop bar, VR menu):

- Nathan Phillips Square: [Toronto City Hall Square 360](https://commons.wikimedia.org/wiki/File:Toronto_City_Hall_Square_360%C2%B0_(42125749800).jpg),
  Stig Nygaard, CC BY 2.0 (2018).
- King Street West: [King Street West, Toronto](https://www.flickr.com/photos/peterleth/34472319075/),
  Peter Leth, CC BY 2.0 (2017). The app uses Flickr's 4096x2048 size.
- Union Station: [Panorama of the new Union Station Toronto trainshed](https://commons.wikimedia.org/wiki/File:Panorama_of_the_new_Union_Station_Toronto_trainshed_(33566973616).jpg),
  Kakurady, CC BY-SA 2.0 (2017).

The 2040 versions edit each photo with an AI image editor (Higgsfield, GPT Image),
front half and back half separately, and blend the edits back in. They are derivatives, so the
Union Station 2040 image is shared under the same CC BY-SA licence as its
original. If you publish the project (Netlify, GitHub Pages), keep
these credits.

Built with [A-Frame 1.7](https://aframe.io). There's no build step: plain HTML,
JavaScript and one JSON file.

## Run it on this PC

```powershell
powershell -ExecutionPolicy Bypass -File serve.ps1
```

Open http://localhost:8000. Drag the photo to look around (it moves with the
mouse, like Google Street View), scroll to zoom, click markers, and press
**Space** to switch between today and 2040.

(Any static server works, for example `npx serve` or `python -m http.server 8000`.
Opening `index.html` straight from disk does **not** work, because the browser
blocks loading `data/locations.json` from a file.)

## Run it on the Quest 2

The Quest Browser only allows VR on **HTTPS** pages or on `localhost`. Choose one:

1. **Netlify Drop (easiest, about 1 minute):** go to https://app.netlify.com/drop,
   drag the `futurecity-vr` folder onto the page, and open the HTTPS link it gives
   you in the Quest Browser.
2. **GitHub Pages:** push this folder to a repository and turn on
   *Settings > Pages*. Open `https://<you>.github.io/<repo>/` on the Quest.
3. **USB cable (good while developing):** turn on developer mode on the Quest, plug
   it in, run `adb reverse tcp:8000 tcp:8000`, then open `http://localhost:8000`
   in the Quest Browser. It loads files straight from your PC as you save them.

In the headset, tap **VR** (bottom right of the page) to enter.

### Controls

| Action | Quest controllers | Desktop |
|---|---|---|
| Select a place, button or marker | Point + trigger | Click |
| Toggle today / 2040 | **A** or **X** | Space |
| Back to the map | **B** or **Y** | M or Esc |
| Previous / next place | Thumbstick left / right | Arrow keys |
| Show / hide the menu in front of you | Grip | (the bottom bar is the menu) |
| Talk to the urban planner | Click a thumbstick | V, or type in the planner box |
| Open place number N from the map | | 1-9 |

The map and each place turn to face wherever the judge is looking when they
open it. To recentre fully, hold the Oculus/Meta button.

## Project layout

```
futurecity-vr/
  index.html                 scene skeleton: skies, lasers, camera
  data/locations.json        ALL content: places, captions, hotspots  <- edit this
  assets/panoramas/          360 photos: <id>-now.jpg, <id>-2040.jpg
    originals/               untouched downloads
    ai-work/                 crops sent to the AI editor + edited results
  tools/blend-2040.ps1       blends an edited crop back into a 360 photo
  tools/crop-panorama.ps1    cuts a crop out of a 360 photo for the AI editor
  tools/roll-panorama.ps1    turns a 360 photo round (to edit the back or a join)
  tools/ground-view.ps1      takes / puts back a top-down view of the ground
  js/app.js                  behaviour: map, locations, era toggle, hotspots, input
  js/components.js           reusable A-Frame bits (Roboto Mono text, buttons, hit areas)
  js/planner.js              voice urban planner: understands requests, draws proposals
  js/voice.js                speech to text (browser speech API or on-device Whisper)
  js/whisper-worker.js       runs Whisper off the main thread
  data/planner.json          planner knowledge: keywords, replies, impacts, zones
  js/panorama-loader.js      loads photos, falls back to placeholders, makes thumbnails
  js/placeholder-panorama.js draws stand-in 360 scenes until real photos exist
  css/style.css              loading screen + desktop control bar
  serve.ps1                  tiny local web server (Windows, no installs)
```

## Add your own places

### 1. Take the "now" photo

- Use a 360 camera (Insta360, Ricoh Theta...) or a phone panorama app that exports
  **equirectangular** images (2:1 ratio, for example 5760x2880).
- Hold it at eye height (about 1.6 m) in good daylight. Note exactly where you stood.
- Resize to **4096x2048** JPG for the Quest (larger images waste memory and load slowly).
- The **centre of the image** is the direction the viewer faces on arrival. To start
  facing somewhere else, set `startYaw` (degrees, + = turn right).

### 2. Make the "2040" version

Edit the *same* photo so the toggle lines up perfectly:

- AI image editing (inpainting) works well. Prompt for things like "replace the car
  lanes with a tram line and protected bike lanes, add street trees, green roofs,
  solar panels". Edit the middle of the image and leave the left and right edges
  alone, because they must meet seamlessly at the back of the view.
- AI editors don't understand 360 images, so edit a normal-looking crop instead.
  That's how the Toronto images were made:
  1. Cut a 1920x960 crop from the middle band of the 3840x1920 photo (the part
     the viewer faces; 180 deg wide, 90 deg tall), e.g. starting at x=1152, y=480.
  2. Edit the crop with the AI tool and ask it to keep the layout and perspective.
  3. Blend it back with soft edges:
     ```powershell
     powershell -ExecutionPolicy Bypass -File tools\blend-2040.ps1 -Panorama assets\panoramas\originals\nathan-phillips-square-original.jpg -Edit assets\panoramas\ai-work\nathan-phillips-square-2040-edit.png -X 1152 -Y 480 -Width 1920 -Height 960 -Out assets\panoramas\nathan-phillips-square-2040.jpg
     ```
     (King Street West, a 4096x2048 photo, used `-X 326 -Y 380 -Width 2048 -Height 1024`.)
     Set `startYaw` to the crop's centre: `(X + Width/2) / imageWidth * 360 - 180`.
  4. Do the view **behind** the viewer too, or the 2040 changes stop when they turn
     around. Turn the 2040 image round by 180 degrees, so the back is in the middle,
     cut a slightly wider crop (220 x 110 degrees, so it overlaps the front edit),
     edit it, blend it in, and turn the result back:
     ```powershell
     powershell -ExecutionPolicy Bypass -File tools\roll-panorama.ps1 -In assets\panoramas\nathan-phillips-square-2040.jpg -Out rolled.jpg
     powershell -ExecutionPolicy Bypass -File tools\crop-panorama.ps1 -Panorama rolled.jpg -X 939 -Y 373 -Width 2346 -Height 1173 -Out assets\panoramas\ai-work\nathan-phillips-square-back.jpg
     # edit the back crop with the AI tool, then:
     powershell -ExecutionPolicy Bypass -File tools\blend-2040.ps1 -Panorama rolled.jpg -Edit assets\panoramas\ai-work\nathan-phillips-square-back-edit.png -X 939 -Y 373 -Width 2346 -Height 1173 -Out rolled-done.jpg
     powershell -ExecutionPolicy Bypass -File tools\roll-panorama.ps1 -In rolled-done.jpg -Out assets\panoramas\nathan-phillips-square-2040.jpg
     ```
     (Same numbers for Union Station; King Street West used `-X 99 -Y 266 -Width 2502 -Height 1251`.)
  5. **Smooth the joins.** Where the front and back edits overlap (about 86 degrees to
     each side) a plain fade leaves see-through "ghosts". Turn the image so a join
     is in the middle (`roll-panorama.ps1 -Shift`), crop 180 x 90 degrees around it,
     ask the AI editor to repaint it as one coherent scene, blend it back, and turn
     back with `-Shift (imageWidth - shift)`. The Toronto images used shifts 1109
     and 3115 (King Street West: 281 and 2419), with
     `-X 960 -Y 587 -Width 1920 -Height 960` (King: `-X 1024 -Y 626 -Width 2048 -Height 1024`).
  6. **The ground at your feet** is squashed into the bottom band of a 360 photo,
     where AI editors can't work. `tools\ground-view.ps1 -Extract` makes a normal
     photo looking straight down; edit that, then `-Apply` maps it back (used for
     Nathan Phillips Square). A `nadirPatch` disc also hides the very bottom.
- Pick a photo with a level horizon. A tilted 360 photo makes the edit look wrong.
- Or paint over it in Photoshop, GIMP or Photopea.
- Base the changes on your city's real climate or master plan if it has one.
  Judges notice.

### 3. Add it to `data/locations.json`

Name the files `assets/panoramas/<id>-now.jpg` and `<id>-2040.jpg` (or any path you
set in `image`). A missing file is replaced by a placeholder automatically, so you
can add places before the photos exist.

```json
{
  "id": "city-hall",                 // lowercase letters, digits, dashes
  "name": "City Hall Square",
  "summary": "One line shown on the map card",
  "placeholder": "street",           // street | parking | river (used until photos exist)
  "startYaw": 0,
  "now":    { "image": "assets/panoramas/city-hall-now.jpg",  "caption": "Today..." },
  "future": { "image": "assets/panoramas/city-hall-2040.jpg", "caption": "In 2040..." },
  "hotspots": [
    {
      "era": "future",               // now | future | both
      "category": "energy",          // issue | transport | energy | nature | water | housing | info
      "yaw": 35, "pitch": 10,        // where the marker sits (see below)
      "title": "Solar canopy",
      "text": "Two or three sentences shown on the info card.",
      "stat": "One punchy number or claim"
    }
  ]
}
```

(JSON doesn't allow comments; they are only here to explain the fields.)

Optional fields:

- `"credit": { "photo": "Name, CC BY 2.0", "source": "https://..." }` shows the
  photo credit in the app. Needed for any Creative Commons photo.
- `"nadirPatch": 44` covers the bottom of the view (44 deg around straight down)
  with a FutureCity disc, to hide a tripod, car roof or camera mount.

### 4. Place the markers

Open `http://localhost:8000/?debug`, go to the place, and **Shift+click** the spot
where a marker should go. The `"yaw": .., "pitch": ..` values are shown at the top
left and copied to the clipboard. Paste them into the hotspot.

All text uses the Roboto Mono web font (from Google Fonts), drawn onto canvas
textures, so any character works in VR.

## Settings

- `?quality=low` draws placeholders at half resolution (faster on old devices).
- `nowYear` and `futureYear` at the top of `locations.json` change the labels.
- The cross-fade length and marker distance are constants at the top of `js/app.js`.

## Before the demo

- The hotspot facts refer to real Toronto plans, but the 2040 scenes are
  concepts. Check each fact against the City of Toronto (TransformTO), TTC and
  Metrolinx (GO Expansion) pages and cite them in your pitch.
- A-Frame loads from the internet. For a venue with bad Wi-Fi, download
  `https://aframe.io/releases/1.7.0/aframe.min.js` into `js/` and change the
  `<script>` tag in `index.html` to `js/aframe.min.js`. The Roboto Mono font
  (Google Fonts) and the Whisper speech model also come from the internet (text
  falls back to the system monospace font offline), so test the whole thing
  offline first.
- Charge the headset. Cast it to a screen (Quest app or the Meta casting site) so the
  audience sees what the judge sees.
