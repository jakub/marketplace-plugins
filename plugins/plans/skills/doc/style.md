# Field guide

A reader skimming the headings should be able to tell you what changed. A reader stopping at a picture should be able to predict what happens next. Keep the page quiet enough to do both. Give the illustration some personality.

## Start with the answer

Put the finding or recommendation in the title and its consequence in a sentence or two. In a long review, follow with a short contents list. In a walkthrough, go straight to the hard step. The shell in `parts.md` supplies the theme control, navigation and wide rows.

```html
<header class="pb-mast">
  <p class="pb-topic">Plans <span>Publishing</span></p>
  <h1>Why the page goes <em>last</em></h1>
  <p class="pb-lede">Plans needs an address for each image before it can publish the HTML.
    Try a page with two screenshots.</p>
</header>
```

Leave out the topic when the title gives enough context. Use the underline for one short word if it helps the reader hear the point. Keep a revision block only when the facts matter to the review.

## Pick the picture by the question

| What the reader asks | What to put beside the answer |
| --- | --- |
| Where did my file go? | Draw the folder, the file and the destination. Let the reader interrupt the upload and see what stays local. |
| How does this break? | Show the caller, the condition and the visible result. Let the reader flip between the failing case and the fix. |
| What changed on screen? | Compare real captures of the same view and caption the changed control. |
| Is this faster? | Use a chart part with the same scale across runs. State the unit, sample and what you measured. |
| Which option do I pick? | Show the trade-off, recommend one, and put the question beside it. A sentence may be enough. |

Draw the object the reader cares about. A tilted sheet of paper and a bright tray make an upload easy to follow. In a dependency graph, clean lines and precise labels do more work. See `diagrams.md` for both recipes. Adapt the style when the subject warrants it.

## Help someone scanning a long review

- Write headings as findings. Keep the trigger, impact and recommendation visible. Put a long log, reproduction or secondary case in a `details` with a specific `summary`.
- Use a callout for a consequence worth stopping at. Choose `note` for context, `decided` for a settled choice or `warning` for an actionable risk. Keep the words meaningful without the symbol or colour.
- Let ordinary paragraphs, lists, code and tables share the page. Use space between sections and fine rules inside data. Reserve filled surfaces for content with a distinct job.
- Use `.num` for aligned figures. Keep labels in sentence case and large enough to read on a phone. Put questions outside any pane that can disappear.

❌ **Important!** Please review the following failure scenario.

✅ **The page stays local.** If the second upload fails, the CLI tries to remove the first image. Check the error for a leftover key.

## Build on the kit

`look.css` sets a warm ground, dark ink, 17 px body type at default zoom and a reading column of about 66 characters. Use the parts in `parts.md` first. Put any page styles after the `<!-- plans:kit -->` line.

- Use `--plans-ink` and `--plans-ink-2` for type. Blue (`--plans-chart-1`) guides the eye to the subject. Orange marks a change or warning. Use `--plans-accent` for a stroke and `--plans-accent-text` for text.
- Take every colour from a `--plans-*` token. Mix a series colour with the ground for an illustration fill. Keep recognisable shapes, labels and a final still in both themes. Check the phone and the narrowest wide-screen cell.
- Show movement once, only on the object or route that explains the change. Put custom motion inside `@media (prefers-reduced-motion: no-preference)`. Readers who skip it get the full answer.

## Reference details

### A title block

`.title-block` is a `<dl>` whose children are `<div>` cells, each with one `<dt>` and one `<dd>`. Put only facts the reader can check in it.

```html
<dl class="title-block">
  <div><dt>Issue</dt><dd class="num">#40</dd></div>
  <div><dt>Date</dt><dd class="num">2026-10-26</dd></div>
  <div><dt>Base</dt><dd><code>d7d17d2</code></dd></div>
  <div><dt>Files changed</dt><dd class="num">14</dd></div>
</dl>
```

### A margin callout

In the plain layout, on a page without `data-base-shell`, `.margin` sits in the outer column at 900 px and wider, with a hairline leader back to the text. Below 900 px it folds under its paragraph. Under the shell there is no outer column, so a `.margin` note always folds into its cell or under its paragraph. Put it right before or inside the paragraph it annotates, and keep it to one or two sentences.

```html
<p>
  <span class="margin">Measured on fractal, 2026-10-26, Chromium 155.</span>
  The check runs four views in about 9 seconds.
</p>
```

### A ruled grid

`.grid-rules` rules the children of any element into hairline cells. Use it for a set of facts or measurements that the reader compares across.

```html
<div class="grid-rules">
  <p><strong>Before</strong><br><span class="num">3,412</span> lines</p>
  <p><strong>After</strong><br><span class="num">1,108</span> lines</p>
  <p><strong>Removed</strong><br><span class="num">2,304</span> lines</p>
</div>
```

### A changed row

Mark the one row that changed with an accent bar, and leave every other row in ink.

```html
<style>
  tr.changed > td:first-child { border-left: 3px solid var(--plans-accent); padding-left: .6rem; }
</style>
<table>
  <thead><tr><th>File</th><th class="num">Lines</th></tr></thead>
  <tbody>
    <tr><td><code>build.mjs</code></td><td class="num">412</td></tr>
    <tr class="changed"><td><code>kit/ask.js</code></td><td class="num">688</td></tr>
  </tbody>
</table>
```

## Never use these

- a loop, a timed reveal of essential information or an animation the reader must catch
- a grid of decorative cards or a row of icons that repeats the headings
- invented revision facts, fake stamps or display type that pushes the answer off the first screen
- web fonts. `--plans-sans` and `--plans-mono` already name the system stacks.
- a CSS `url()` that points at a file. The viewer blocks the request, and the build check fails it.
- a sticky sidebar or a sticky top bar. Under the shell the right edge holds content, and the dock carries the navigation at every width.
- traffic-light status colours, such as green for done and red for failed. A status reads from its glyph and its word, and only `changed` takes the accent.
- an authored chart coordinate: a bar width, an offset or an SVG point placed by hand for a value. A chart part places each mark from its value, so the drawing can't drift from the number.
- a `prefers-color-scheme` query in page CSS under the base, or a `<picture>` source switched by scheme. The theme switch sets the scheme on the page, and a query reads the system setting, so the page would disagree with the reader's pick.
