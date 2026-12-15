# Configuration

Run `/ui help` for the searchable **Settings** reference: purpose, current/default values, allowed values and a ready-to-edit example for every key. Type a key or value to filter; ↑/↓ select, PageUp/PageDown scroll, Enter inserts an example as a draft, and Esc closes. Nothing executes until you submit the draft; existing editor text is never replaced. `/ui reset` disables custom UI and preserves saved preferences—it does not restore factory defaults. Settings are device-local, outside the repository, so Git does not synchronize them.

Run `/ui settings` to inspect active settings and their file path. Settings changes save atomically and reload Pi. Invalid configuration disables custom UI while leaving `/ui reset` available to repair it.

| Key | Default | Values |
| --- | --- | --- |
| enabled | true | true / false |
| padding | 1 | Integer 0–3 |
| verticalPadding | 1 | Integer 0–3 |
| todos | true | true / false |
| focusMode | false | Show compact tool output, footer and TODO summary |
| tokenUsage | true | Show shared-turn/tool-model labels and latest-turn footer status |
| usageStatus | true | Built-in CPU/RAM, load, session age and supported provider quotas; false stops collection and quota requests |
| activityStatus | true | Use event-driven labels in Pi’s native working indicator |
| activityChars | false | Add a live streamed reply character count to the working label; requires `activityStatus` |
| promptSuggestions | false | Inline completion from session history as you type, plus an optional model-written placeholder in the empty editor; Right Arrow accepts, Enter sends; Tab remains native autocomplete |
| promptBorders | true | true / false |
| promptStyle | right | right / outline / accent |
| promptLabel | You | Text up to 60 characters; empty string hides it |
| promptBorderColor | #5F929B | Theme color below or six-digit hexadecimal color |
| footer | detailed | compact / detailed |
| previewLines | 12 | Integer 3–100 |
| reducedMotion | false | true disables animated pulse redraws; running colors remain static |
| pulseSpeed | normal | slow / normal / fast |
| pendingColor | borderMuted | Theme color below |
| runningColor | warning | Theme color below |
| successColor | borderMuted | Theme color below |
| errorColor | error | Theme color below |

Submitted prompts default to `right`: Pi’s native panel with a thick right-side bar and inline `You:` label. Use `/ui set promptStyle accent` for a thin left accent or `/ui set promptStyle outline` for a full outline. Both retain the active theme background and native Markdown rendering. Run `/ui set promptBorders false` to return to Pi’s native rendering. An existing explicit setting is preserved. Right and accent panels show an inline label (`You: message`) on the first text row; wrapped lines align under the message, without repeating the label. On very narrow terminals the label is hidden to leave room for message content. `/ui set promptLabel Omid` sets an explicit name, and `/ui set promptLabel ""` hides it. The default is `You`; no system username is read. Labels are plain text, clipped to the available width, and do not change stored prompts. Their outer terminal gutter uses the shared `padding` setting. The outline aligns with the shared panel gutter. No extra rows or columns are added outside the border. Border cells use the terminal background, while the original message background is confined to the interior, preventing a blue halo outside the outline. Pi's single top/bottom padding rows are removed, while side spacing and intentional blank lines inside messages remain unchanged. Exact pixel equality depends on the terminal font and cannot be guaranteed with whole character cells. `/ui reset` removes the decorator on reload; `/ui enable` restores it only when `promptBorders` is enabled. `promptBorderColor` accepts colors such as `#5F929B` (muted cyan). The feature decorates Pi's exported user-message component; other extensions modifying the same renderer may conflict.

Colors: `borderMuted`, `muted`, `dim`, `accent`, `warning`, `success`, `error`. These use the active theme rather than fixed RGB values.

The running pulse uses one shared timer for active tool frames and the active TODO item. It defaults to `normal` (450ms), with `slow` at 700ms and `fast` at 250ms. Set `/ui set reducedMotion true` to keep running colors static and avoid animation redraws.

`padding` controls custom horizontal gutters and tool content padding. When Workbench owns the prompt editor, it also controls the prompt input padding so its cursor stays aligned with the inset borders, regardless of Pi's `editorPaddingX` value. Other extensions' custom editors are left untouched. `verticalPadding` controls spacing inside tool frames. When a narrow frame puts usage on separate rows, those rows fill the bottom padding before adding height. Native transcript padding remains controlled by Pi's own `outputPad` setting.

Collapsed previews apply an additional line limit after native rendering. Expand a tool for its native expanded output. Error results are not additionally clipped by this extension. Generated shell timer lines are suppressed in favor of border timing; command output that happens to match a timer line is retained.

The footer uses cumulative session statistics, including recorded compaction/summary/nested-tool usage. Routing metadata and the cache-hit percentage come from the active branch's latest assistant message, not an off-branch response. Missing token/cost fields display `—`; genuine reported zero stays `0`. When some records lack a field, its known subtotal is shown as an exact lower bound, such as `↑≥100` or `$≥0.1`, rather than a complete or estimated total. Cache hit is omitted when the latest branch turn lacks the required input/cache fields. Ordinary tools without independent model usage do not make the session total partial. Below 60 usable columns, the footer gives model and context priority, abbreviates the location when needed, and displays only whole usage fields that fit. Lower-priority cache metrics may be omitted in this view; companion statuses are still shown and wrapped. The `compact` preference still hides the location row. In detailed mode, the footer uses a segmented status rail with `⌂` for path, `⑂` for branch, and ` | ` between groups. The first line contains muted location metadata and accented model identity; the second line contains color-coded token/cost/context fields and quota/system statuses. Context pressure uses a warning tone, and exceptional extension statuses use warning/error colors. Quota loading/unavailable is a warning state, not an error; red is reserved for failures, expiry, exceeded limits, and critical states. Separators and labels remain readable when terminal colors are unavailable.

TODO and explicit tool-title history live in the Pi session. Visibility toggled with `/todos` is session-local; use `/ui set todos false` for a persistent preference. The viewport shows four items, with Alt+K (up) / Alt+J (down) or `/todos up|down` for longer plans. Automatic follow prioritizes the active item, then the first pending item, and shows the final four completed items when nothing remains unfinished. Completing a task advances the viewport without requiring a new active status. Manual browsing pauses follow until `/todos follow`. Scroll offsets are presentation-only: status updates retain them (clamped to list length), while new plan titles, empty plans, session reload/resume and tree navigation reset follow mode. No task status is changed by scrolling.
