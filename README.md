# pinup

A design canvas that lives in your repository. Boards are plain HTML pages, the canvas that lays them out is a [JSON Canvas](https://jsoncanvas.org/spec/1.0/) file, and comments pinned on the boards are GitHub issues. Everything is a file or an issue: reviewed in pull requests, kept in history, edited in any editor.

```sh
npx --allow-git=root github:latekvo/pinup path/to/designs   # opens every .canvas under the path
```

![The demo canvas with a comment thread open](docs/demo.png)

## How a canvas is stored

| What                                      | Where                                                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| The layout: boards, groups, notes, arrows | `*.canvas`, JSON Canvas 1.0 (Obsidian's format)                                                                                |
| A board                                   | any `.html` page, opened as is; images and `.md` files work too                                                                |
| A board showing part of a page            | a file node whose `subpath` is a [media fragment](https://www.w3.org/TR/media-frags/#naming-space) `#xywh=x,y,w,h`, in page px |
| The page's width                          | `<meta name="viewport" content="width=1440">` in the page; else the right edge of the `xywh` region; else the node's width     |
| A comment thread                          | a GitHub issue labelled `design-comment`; replies are its comments, resolving closes it ([format](docs/threads.md))            |

File paths in a canvas are relative to the canvas file. A minimal canvas:

```json
{
  "nodes": [
    { "id": "home", "type": "file", "file": "home.html", "x": 0, "y": 0, "width": 1280, "height": 900 },
    {
      "id": "grid",
      "type": "file",
      "file": "home.html",
      "subpath": "#xywh=0,520,1280,380",
      "x": 1480,
      "y": 0,
      "width": 1280,
      "height": 380
    }
  ],
  "edges": []
}
```

## Using it

- **Look**: drag to pan, Ctrl+wheel or pinch to zoom, Shift+1 fits everything, Shift+2 the selection. Zoomed out, boards show as screenshots; zoomed in, as live pages (at most 12 at once), so a canvas of 72 boards opens in under 2 seconds once its screenshots are cached.
- **Try a board**: double-click it to use the live page (links, hovers, forms); Esc leaves.
- **Edit the canvas**: drag boards (a group moves with what is inside it; drag a group by its name), resize from the corner, double-click the canvas for a note, Delete removes, Ctrl+Z undoes. Every change is saved to the `.canvas` file at once, as a diff you can review.
- **Comment**: press C and click a spot. The comment becomes an issue pinned to that spot of that page, so it shows on every board of the page and follows the page when boards move. Reply, resolve and reopen in the panel or on GitHub; both stay in step.
- **Edit the pages**: save a board's HTML or CSS in your editor and every board showing it reloads.

## Commands

```
pinup [serve] [path]   open the canvases under path in the browser (--port, --no-open)
pinup check [path]     validate the canvases: JSON Canvas 1.0, unique ids, files that exist, xywh regions
pinup threads [path]   list the comment threads (--state open|closed|all, --json)
  --repo owner/name    where the issues live (default: the origin remote)
  --label name         the label marking them (default: design-comment)
```

Comments use `GH_TOKEN`, `GITHUB_TOKEN` or the GitHub CLI's login (`gh auth login`). Pinning a new comment takes triage access to the repository (the label needs it); replying takes what commenting on an issue takes. Private repositories work: comments go only to the GitHub API, with your own token.

Screenshots need Chromium for Playwright (`npx playwright install chromium`); without it every board shows live, up to 12 at a time. They are cached in `~/.cache/pinup`, keyed by the hash of every local file the page loaded.

## The server

`pinup` runs two servers on 127.0.0.1: the viewer, which writes canvases and talks to GitHub with your token, and on another port (the next one when free) the repository's files, read-only. Boards are pages with scripts, so they load from the files server, a different origin: a board can't call the viewer's API or reach into the viewer. Both answer only requests addressed to 127.0.0.1 or localhost (no DNS rebinding) and refuse cross-site requests; the viewer takes writes only from its own page.
