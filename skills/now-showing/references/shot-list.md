# trailer.json, field by field

A complete plan:

```json
{
  "url": "https://example.com/",
  "format": "16:9",
  "ready": { "wait": 1.5 },
  "hide": ["#cookie-banner"],
  "scenes": [
    { "id": "opening", "seconds": 2.5, "ready": { "wait": 0.5 }, "move": { "type": "hold" } },
    { "id": "features", "seconds": 3, "start": { "element": "#features", "offset": -300 }, "move": { "type": "glide", "element": "#features" } },
    { "id": "detail", "seconds": 2.5, "start": { "scroll": 2400 }, "move": { "type": "push", "element": "#chart", "zoom": 1.6 } }
  ],
  "cards": [
    { "id": "question", "text": "Where does the tide go?", "seconds": 1.6, "source": "page" },
    { "id": "end", "text": "Example", "small": "example.com", "seconds": 2, "source": "page" }
  ],
  "order": ["opening", "question", "features", "detail", "end"]
}
```

All times are seconds. All distances are CSS pixels of the page window. Every scene loads the page anew, so scenes do not influence each other.

## The film

| Field | Meaning | Default |
|---|---|---|
| `url` | the page, `http` or `https` | required |
| `format` | `16:9` (1920 x 1080), `4:5` (1080 x 1350), `9:16` (1080 x 1920) | `16:9` |
| `fps` | 24, 25, 30, 50 or 60 | 30 |
| `scale` | picture pixels per page pixel. 2 means a 540 pixel wide window in a 1080 pixel wide film, so an upright film shows the phone layout with readable text. It must divide the picture into whole pixels: 1, 1.2, 1.25, 1.5, 2, 2.5 and 3 do | 1 for 16:9, else 2 |
| `locale` | language the page is asked for | `en-US` |
| `ready` | when the page counts as ready, see below | `{ "wait": 1.5 }` |
| `hide` | list of CSS selectors to make invisible | none |
| `scenes`, `cards` | see below | |
| `order` | the ids of scenes and cards in the order of the film. Cuts between them are hard | required |
| `cardStyle` | `background`, `color` (like `#1a2b3c`), `font`, `weight`, `uppercase`. A colour that would be hard to read on the background is replaced, with a warning | taken from the page's main heading |
| `audio` | `file` (relative to the plan), `volume` (1 is unchanged), `fadeOut` (1.5) | silent |
| `poster` | `scene` and `at` (seconds into it) for `poster.jpg` | middle of the first scene |

`ready` can also stand inside a scene and then counts for that scene only:

- `wait`: seconds of page time to let pass after loading. Use a small number to catch an opening animation.
- `expression`: JavaScript that is true when the page is ready, for example `"document.querySelector('.loader') === null"`.
- `timeout`: give up after this many seconds of page time (30).

## Scenes

`id` (small letters, digits, `-`), `seconds`, `move`, and optionally `start`, `ready`, `note`.

`start` says where the scene begins. One of:

- `{ "scroll": 1200 }` or `{ "scroll": "40%" }`
- `{ "element": "#features", "offset": -200 }`: the element in the middle of the window (at the top if it is taller), moved by `offset`
- `{ "wheel": 6, "every": 0.35 }`: that many notches of the mouse wheel, with a pause after each. For pages of the kind `wheel`. Take the numbers from `scout.json`. Negative numbers turn backwards.
- nothing: the top of the page

plus `wait`: seconds to let pass there before the camera runs. Leave it out to film things that fade in on arrival.

## Moves

| Move | Fields | What it does |
|---|---|---|
| `hold` | none | The camera stands still, the page moves. |
| `glide` | `to` (pixels or `"60%"`) or `element` with `offset`; `ease` | Scrolls softly from the start to there. About one window height in 3 seconds is pleasant. |
| `push` | `element`, `zoom` (1.05 to 3, default 1.5), `ease` | Moves slowly closer. The page is drawn larger, so it stays sharp. It costs more time per frame. |
| `wheel` | `at` (list of seconds), `delta` (120) | Turns the wheel one notch at each of these moments. For pages of the kind `wheel`. |
| `pointer` | `path`: list of `{ "at": 0, "x": 0.2, "y": 0.5 }`, x and y from 0 to 1 | Moves the mouse, for hover effects. The arrow itself is not in the picture. |
| `click` | `element`, `at` (0.5, or the middle of a shorter scene), `confirmed` | Clicks once. Needs `"confirmed": true`, which only the user can give. Form fields, submit buttons and downloads are refused. |

`ease` is `inOut` (default), `out` or `linear`.

## Cards

`id`, `text`, `seconds`, `source`, and optionally `small` for a second, smaller line. `text` and `small` together have at most six words. `source` is `page` (the tool checks that the words are on the page) or `user`. The site's own host name always counts as being on the page. The words fade in and out; the picture around them does not.

## What is filmed again after a change

Changing a scene or card films only that one again. Changing `url`, `format`, `fps`, `scale`, `hide`, `locale` or the general `ready`, and switching `--gpu` on or off, films everything again. Changing `cardStyle` films the cards again. Changing `order`, `audio` or `poster` needs only `cut` and `proof`. `--fresh` films everything again without a change, for example because the website itself is different now.
