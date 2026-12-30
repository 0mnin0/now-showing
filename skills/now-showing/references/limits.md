# What it cannot do, and what to do about it

## Time

Filming takes much longer than the film. Every frame is drawn completely, however long that takes. A normal page needs a fraction of a second per frame. A heavy WebGL page without a graphics card can need several seconds. `shoot --estimate` measures it for your page before you start. A scene that begins late on the page also has to be played up to that point first.

`--gpu` uses the graphics card. On a computer that has one, WebGL pages become much faster.

## A lighter version of the site

Some sites notice that there is no graphics card and show a simpler version: a still picture instead of 3D, fewer effects. The film then shows exactly that. You see it on the contact sheet. Ways out: film with `--gpu` on a computer with a graphics card, or, if it is your site, open it with the switch it may have for the full version.

## What the stopped clock does not reach

These run in real time and therefore jump in the film. scout, shoot and the proof warn about them when they are in view.

- animated GIF, WebP, APNG and AVIF pictures
- canvases drawn by a web worker (OffscreenCanvas), and anything a worker times itself
- live video streams

Not detected: animated pictures that a script draws or loads in an unusual way, CSS worklets, and code that reads the time from a server. Sound on the page is never recorded.

Videos on the page are moved frame by frame. This works for files the installed browser can play; Chromium without licensed codecs does not play H.264.

## What it does not film

- pages behind a login, a paywall or a bot check. It uses an empty browser profile and never types anything.
- several pages in one plan. A confirmed click may lead to another page of the same site, but the plan has one address.
- content in shadow trees (web components) and in frames can be filmed but not addressed by a selector.
- pages that need the camera, microphone, location or a download.

## The film itself

- hard cuts only, no transitions, no text over the picture
- no music. Bring your own file and make sure you may use it
- it does not replace an editor. The frames are ordinary JPEG files, so an editor can go on from there

## Side effects

Filming opens the page many times, once per scene and more often for preview and scout. Visitor statistics of the site will count this.

The capture time in the proof is the sum of all runs in that output folder for this format, repeated scenes included.

Two plans of the same format in one output folder replace each other's scenes and film. Give each its own folder with `--out`.

## Networks

Without `--local`, Chrome reaches the internet only through a filter that the tool starts on your computer. If your network needs a proxy of its own, set `HTTPS_PROXY` (and `HTTP_PROXY`); the filter then uses it. It must be an `http://` proxy; `NO_PROXY` takes host names and endings, no address ranges. Such a proxy looks up names by itself, so a private name that only the proxy knows is not recognised as private. Settings made only in the system or in the browser are not read. Video calls and QUIC connections do not work while filming.

## Programs in unusual places

Chrome, ffmpeg and ffprobe are looked for in their usual places. If yours are elsewhere, set `CHROME_PATH`, `FFMPEG_PATH` and `FFPROBE_PATH` to the program files.

## Repeating

Random numbers on the page are the same in every run (`Math.random` starts from a fixed value), so that an interrupted scene can be continued. The page's date stays at the day the shoot began. If the website has changed in the meantime, use `shoot --fresh`: it films everything again with today's date.
