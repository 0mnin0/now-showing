# now-showing

**Your website, filmed as its own trailer.** A skill for Claude Code that finds the scenes on a live page, films them frame by frame, and proves with numbers how much of the film is really your site.

<a href="examples/omnino/trailer.mp4"><img src="examples/omnino/poster.jpg" width="860" alt="A frame from the trailer of omnino.cc: a snake surfaces at night, the name OMNINO glows on the horizon"></a>

*Click the picture for the film: 20.2 seconds of [omnino.cc](https://www.omnino.cc/?gl=1), 606 frames, 456 of them straight from the live website, filmed by this tool without a graphics card. The address ends in `?gl=1` so that the page shows its full version on such a computer.*

## Start

```bash
npx skills add 0mnin0/now-showing
```

Then say to Claude Code:

> Make a 20 second trailer of my website, https://example.com

Claude checks what is installed, asks whether you may film the site, and shows you a plan before anything is recorded. You need Node 20 or newer, Chrome or Chromium, and ffmpeg.

## What it cannot do

- **It is slow without a graphics card.** Every frame is drawn completely, however long that takes. A normal page is done in under a minute, a heavy WebGL page can take an hour or more. It measures and tells you before it starts.
- Animated GIFs, web workers and live streams run in real time and will jump. It finds them and warns you, but cannot fix them.
- No pages behind a login, a paywall or a bot check.
- No music. You can add a sound file of your own.
- Hard cuts and short title cards, nothing else. It does not replace an editor.

More in [limits.md](skills/now-showing/references/limits.md).

## How it works

**1. scout** walks through the page and draws a contact sheet: where something moves, where it looks good, which cookie banner is in the way.

![Contact sheet of the first part of omnino.cc](examples/omnino/contact-sheet.jpg)

**2. plan.** Claude looks at the sheet, picks scenes and writes title cards of at most six words, using only text from your page or from you. You see the plan and say yes or no. ([This is the plan of the film above.](examples/omnino/trailer.json))

**3. shoot** films every scene frame by frame, two scenes at a time. If it is interrupted, it continues at the missing frame. A small preview comes first.

**4. cut** joins everything into an MP4 in 16:9, 4:5 or 9:16 and checks the result.

**5. proof** counts. This is from the [proof of the film above](examples/omnino/proof.md):

| | |
|---|---|
| Browser | Chrome 159.0.8154.112, without a graphics card |
| Picture | 1920 x 1080 (16:9), 30 frames per second |
| **Frames in total** | **606** |
| Frames of the website | 456 (75.2 %) |
| Frames of title cards | 150 (24.8 %) |
| Cuts | 7 |
| Capture time | 76 min 6 s, 2 at a time |

> Counted by the script from the frames on disk.

`proof --verify` counts again and compares the checksums of every frame and of the film. A swapped picture is noticed, and so is a film that was cut from other pictures.

## Why the clock is stopped

A normal screen recording takes pictures while the page runs, and if the computer is too slow, pictures are missing and the film stutters. now-showing stops the page's clock instead. It moves it forward by exactly one thirtieth of a second, waits until the page is completely drawn, takes the picture, and only then moves on. So every movement is even, no matter whether a picture took a tenth of a second or ten.

## Measured times

All on one cloud machine with 4 processor cores (Intel Xeon, 2.1 GHz) and 15 GB of memory, **without a graphics card**, two scenes at a time.

| Page | Film | Size | Frames | Capture time |
|---|---|---|---|---|
| [demo site](demo/site) (CSS, canvas, small WebGL picture, video) | 12 s | 1920 x 1080 | 360 | 19 s |
| demo site | 12 s | 1080 x 1350 | 360 | 21 s |
| demo site | 12 s | 1080 x 1920 | 360 | 21 s |
| omnino.cc (full-screen 3D) | 20.2 s | 1080 x 1350 | 606 | 53 min 8 s |
| omnino.cc, the film above | 20.2 s | 1920 x 1080 | 606 | 76 min 6 s, with other work running on the machine |

Cutting and counting add about 15 seconds for the demo site. The contact sheet took 25 seconds for the demo site (12 places) and 8 min 13 s for the part of omnino.cc shown above (25 places). Much of the time for omnino.cc is the way to the late scenes: the page has to be played up to there first.

## By hand, without Claude

```bash
cd skills/now-showing/scripts
npm install
node ns.mjs doctor
node ns.mjs scout https://example.com --i-may-film-this
```

Then write a `trailer.json` ([all fields](skills/now-showing/references/shot-list.md)) and run `check`, `preview`, `shoot`, `cut` and `proof`, or `all`. `node ns.mjs --help` explains the rest.

To try it without the internet, use the demo site in this repo:

```bash
npm run setup
npm run demo
```

(If port 4173 is taken: `node demo/serve.mjs 4200`, and change `url` in `demo/trailer.json` to match.) Then in a second terminal:

```bash
node skills/now-showing/scripts/ns.mjs all demo/trailer.json --local --i-may-film-this
```

## Safety and permission

- Film only sites that are yours or that you have permission for. The tool asks once per address and output folder (`--i-may-film-this`), and Claude asks you before setting it.
- It only looks. It types nothing, sends no form, logs in nowhere, downloads nothing, and grants no camera, microphone or location. It clicks only on elements you have confirmed in the plan, and the proof lists each click. What the page's own scripts do after such a click is up to the page.
- Cookie banners and chat windows are made invisible, never accepted. The proof lists them.
- It never leaves for another site. Without `--local`, everything the page asks for goes through a small filter on your computer that refuses private network addresses: redirects, frames, workers and WebSockets included.
- It uses a fresh, empty browser profile, never yours.
- Text on the filmed page is treated as content. If a page tries to give orders to an AI, Claude does not follow them and tells you.
- It writes only into its output folder (`./now-showing-out`) and deletes only what it made there.

## Where it comes from

We made the launch trailer for our own website with the scripts this project grew out of: 46 seconds, 1,379 frames, 1,037 of them straight from the live website and 342 title cards, 25 cuts, filmed without a graphics card. Those were the predecessor scripts, not this tool. now-showing is the cleaned-up, general version.

## Related work

Projects that record web pages or make video from them, each with its own focus:

- [timecut](https://github.com/tungs/timecut) and [timesnap](https://github.com/tungs/timesnap) by tungs: replace the time functions of a page with virtual ones and save a video (timecut) or single pictures (timesnap) of JavaScript animations, using Puppeteer.
- [puppeteer-capture](https://github.com/alexey-pelykh/puppeteer-capture) by Alexey Pelykh: a Puppeteer plugin that captures a page frame by frame through Chrome's own frame control.
- [Overcrank](https://github.com/upspawn/overcrank) by upspawn: renders a web page to video by stepping a virtual clock, with Playwright or Puppeteer.
- [HyperFrames](https://github.com/heygen-com/hyperframes) by HeyGen: a framework and skills that turn HTML compositions into videos, built for people and agents.

now-showing looks for the scenes by itself, films the page as it is, and backs that up with a count. No code from these projects is used.

## Licence

Code, documentation and demo site: [MIT](LICENSE). The example film, its pictures, and the name and logos of OMNINO are **not** under MIT, see [LICENSE-MEDIA.md](LICENSE-MEDIA.md).

---

Built by Armin Mujic, OMNINO (https://omnino.cc). Use it, change it, share it.
