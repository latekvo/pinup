# Comment threads as GitHub issues

One thread is one issue carrying the label (`design-comment` unless `--label` says otherwise). The issue's comments are the thread's replies; a closed issue is a resolved thread. Anything done on GitHub (replying, editing, closing, relabelling) shows in the viewer within 20 seconds, and the reverse.

The issue body is the opening comment, then where it is pinned:

```markdown
The hero button is too small

<sub>Pinned on [`examples/home.html`](https://github.com/o/r/blob/<commit>/examples/home.html) at 256, 360, on the canvas [`examples/demo.canvas`](…), commit e307fd5</sub>
<!-- pinup {"v":1,"canvas":"examples/demo.canvas","file":"examples/home.html","node":"home","x":256,"y":360,"commit":"e307fd5…"} -->
```

The `<sub>` line is for people reading the issue on GitHub; the HTML comment is what the viewer reads. Its fields, every path relative to the repository root:

| Field    | Meaning                                                                                                                                                             |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `v`      | 1                                                                                                                                                                   |
| `canvas` | the canvas the comment was made on                                                                                                                                  |
| `file`   | the page or image the spot is on; `x`, `y` are in its CSS px (an image's natural px), so the pin shows on every node of the file that shows the spot, on any canvas |
| `node`   | with `file`: the node clicked. Without `file`: the text, link or group node the spot is on; `x`, `y` are from its top left corner                                   |
| neither  | `x`, `y` are a point on the canvas                                                                                                                                  |
| `commit` | `HEAD` when the comment was made; the `<sub>` line adds "with uncommitted changes" when the file differed from it                                                   |

An issue whose body loses the HTML comment is still listed, as not pinned anywhere. Editing the opening comment in the viewer keeps the footer.
