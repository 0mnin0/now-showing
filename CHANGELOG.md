# Changelog

## 1.0.0

First version.

- `scout` walks through a page and draws a contact sheet with motion, detail, headings and warnings
- `check` reads the plan and names line and field of every mistake
- `preview` and `shoot` film frame by frame with the page's clock stopped, two scenes at a time, and continue after an interruption
- camera moves: `hold`, `glide`, `push`, `wheel`, `pointer`, `click`
- `cut` joins scenes and title cards into an H.264 MP4 in 16:9, 4:5 or 9:16 and checks the result
- `proof` counts frames and checksums, `proof --verify` counts again
- without `--local`, all traffic of the page passes a filter that refuses private network addresses
- the skill for Claude Code, a demo site that needs no internet, tests on Ubuntu and Windows
