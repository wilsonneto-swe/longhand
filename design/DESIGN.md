# Longhand: design

A dark desktop editor for people who still write code by hand. A familiar layout (activity rail,
side bar, tabbed editor, bottom panel, status bar) and no AI pane. Every region is a floating
rounded panel on a darker base, with 8px gaps.

This file is the source of truth for values. `tokens.css` has the same values as CSS custom
properties; the app's copy is `src/renderer/styles/tokens.css`.

## 1. Typography

| Role | Font | Size / line height | Notes |
| --- | --- | --- | --- |
| UI (labels, tabs, tree, buttons) | Inter, then -apple-system, Segoe UI, sans-serif | 13px | Weights 400, 500, 600 |
| Small UI (status bar, captions, badges) | Inter | 12px (badges 11px) | |
| Code editor | JetBrains Mono | 14px / 23px | Comments italic |
| Gutter line numbers | JetBrains Mono | 13px, right aligned | Tabular numbers |
| Terminal | JetBrains Mono | 12.5px / 20px | |
| File names in tabs and tree | Inter 13px | | File-type glyph in JetBrains Mono, 8.5 to 9px bold |

Both fonts are bundled with the app (no network).

## 2. Color

### Surfaces
| Token | Value | Use |
| --- | --- | --- |
| `--bg` | `#0B0C10` | Window base, behind the panels |
| `--panel` | `#14151B` | Side bar, editor, bottom panel |
| `--raised` | `#1A1C23` | Cards: the ⌘K palette, dialogs |
| `--control` | `#15161D` | Title-bar pills (repository, search) |
| `--control-active` | `#23252F` | Active tab, active segmented tab, key chips |
| `--rail-active` | `#1D1F28` | Active activity-rail button |
| `--row-selected` | `#222738` + ring `inset 0 0 0 1px rgba(125,166,255,.22)` | Selected tree row |
| `--track` | `#0F1015` | Segmented control track, inputs, code blocks |

### Lines
| Token | Value |
| --- | --- |
| `--line-panel` | `rgba(255,255,255,.06)` panel borders |
| `--line-inner` | `rgba(255,255,255,.05)` separators inside panels |
| `--line-control` | `rgba(255,255,255,.08)` pill and key-chip borders |

### Text
| Token | Value |
| --- | --- |
| `--text-strong` | `#FFFFFF` |
| `--text` | `#E6E8EF` |
| `--text-code` | `#D3D7E2` (plain identifiers) |
| `--text-2` | `#B4B9C6` |
| `--text-muted` | `#8A90A0` (passes 4.5:1 on the panel) |

### Accents
| Token | Value | Use |
| --- | --- | --- |
| `--blue` | `#7DA6FF` (hover `#A9C3FF`) | Primary action, caret, links, focus, function names, changed lines |
| `--teal` | `#6FD6C2` | Worktree chip, types, added lines, a ready language server |
| `--peach` | `#F2B77E` | Strings and numbers, the git letter M, a paused debug session |
| `--lavender` | `#C3A6FF` | Keywords, the ƒ symbol glyph |
| `--pencil` | `#FF8A75` | Errors, deletions, breakpoints |

### Syntax theme
| Scope | Color | Style |
| --- | --- | --- |
| keyword | `#C3A6FF` | 600 |
| function / method | `#7DA6FF` | |
| type, class | `#6FD6C2` | |
| string, number | `#F2B77E` | |
| comment, doc comment | `#8A90A0` | italic |
| identifier, punctuation | `#D3D7E2` | |
| template variable (`{{host}}`) | `#7DA6FF` | |

## 3. Shape and depth
- Radius: panels 16, cards and the palette 18, tabs 10, rail buttons 12, icon buttons 9, tree rows 9, current-line band 7, pills and chips 999.
- Panel: `1px solid rgba(255,255,255,.06)`, no outer shadow.
- Active tab: `inset 0 1px 0 rgba(255,255,255,.06), 0 2px 8px rgba(0,0,0,.25)`.
- Floating card (palette, dialogs): `inset 0 1px 0 rgba(255,255,255,.06), 0 40px 100px rgba(0,0,0,.6)`, over a backdrop `rgba(5,6,9,.62)` with a 3px blur.
- Primary button: blue fill, text `#0B0C10`, `0 4px 14px rgba(125,166,255,.3)`.
- Caret: 2px blue, `0 0 8px rgba(125,166,255,.7)` glow, blinks at 1.1s.

## 4. Layout (1440×900 reference)

```
┌ title bar 46px ──────────────────────────────────────────────────────────────┐
│ ● ● ●  [repo / branch · Worktree ▾]    [ search pill  ⌘K ]          [▢] [▭] │
├──────┬────────────┬──────────────────────────────────────────────────────────┤
│ rail │ side bar   │ editor panel (flex)                                      │
│ 48px │ 260px      │  tab strip 44 · breadcrumb 30 · code + minimap 76px      │
│      │            ├──────────────────────────────────────────────────────────┤
│      │            │ bottom panel 212px (segmented tabs 44 + content)         │
├──────┴────────────┴──────────────────────────────────────────────────────────┤
│ status bar 30px                                                              │
└──────────────────────────────────────────────────────────────────────────────┘
```
- Outer padding 8px left and right, 8px between panels; the gaps are the handles that resize them. The title bar and the status bar sit on `--bg`, not in panels.
- macOS: the native title bar is hidden and the window buttons sit inside the 46px bar (16px from the left). Windows and Linux keep the native frame and its menu, with the 46px bar below.

### Title bar
- **Repository pill** (left): `--control` pill, 30px tall: repository icon, repository name (600, `--text`), `/` (`--text-muted`), branch icon, branch name, then a **Worktree** chip (teal text on `rgba(111,214,194,.12)`, 20px tall, 11px 600) and a chevron. Click: switch branches or worktrees.
  - The chip shows only when the folder is a linked git worktree: `git rev-parse --git-dir` differs from `git rev-parse --git-common-dir`.
  - Accessible name, e.g. "Repository bookshelf, branch feature/search, checked out in a worktree".
- **Search pill** (center, up to 480px): magnifier, "Search files, symbols, text and commands", the `⌘K` chip on the right. Opens the palette.
- **Right**: toggle side bar and toggle panel icon buttons.

### Activity rail (48px)
40×40 buttons, 12px radius, icons 19px with stroke 1.7. Active: `--rail-active` + `--text`. Inactive: `--text-muted`. Order: Explorer, Search, Source Control (blue count badge), Run and Debug, Database.

### Side bar (260px)
- Header 42px: the view's name (12px 600 `--text-2`).
- Explorer: a project row 30px (chevron, folder name 600, branch chip on the right; the explorer's actions replace the chip on hover). Tree rows 28px, radius 9, indent 6px + 16px per level. A file's glyph is a 16px rounded square with its extension in mono, tinted by type. Folders use an outline folder icon. The git status letter sits on the right (M peach, A and U teal, D pencil); folders holding changes get a dot.
- **Outline** below the tree: the symbols of the file in front, ƒ in lavender italic, line numbers on the right; the symbol at the cursor is marked.
- Source Control: the branch line (with the Worktree chip), the commit box and its primary button, sections with counts (Staged Changes, Changes, Worktrees), rows like the tree's with the status letter on the right.

### Editor panel
- Tab strip 44px: pill tabs 32px tall, radius 10. Active: `--control-active` with the tab shadow, white text, close ×. Inactive: transparent, `--text-muted`; unsaved: a dot.
- Breadcrumb 30px, 12px muted, chevron separators, the symbol at the cursor in `--text`.
- Gutter: line numbers 46px wide, then the change marks (3px bars: teal added, blue changed; a pencil notch where lines were deleted), then the fold chevrons. Opaque (`--panel`): long lines scroll behind it.
- Word wrap (`⌥Z`): the rows after the first keep the line's indentation, up to half of the editor. The line number, breakpoint and fold chevron sit on the first row; the change bar spans them all.
- Current line: a band `rgba(125,166,255,.09)` with `inset 0 0 0 1px rgba(125,166,255,.12)`, radius 7, 8px in from the panel's edge.
- Indent guides 1px `rgba(255,255,255,.07)`; the current block's in `rgba(125,166,255,.45)`.
- Minimap 76px with a 1px left separator; its viewport box `rgba(255,255,255,.05)`, radius 5.

### Bottom panel (212px)
- Header 44px: a segmented control (track `--track`, radius 11, 3px padding; tabs 26px tall, radius 8): Terminal, Problems (count), Debug Console, HTTP. On the right: the blue **Run** pill (with its shortcut), the terminal picker, new terminal, maximize, hide.
- The terminal fills the width.

### Status bar (30px, 12px, `--text-muted`)
- Left: branch icon + `repository / branch ↑2 ↓1`, then **Worktree** (teal, with its icon) and the worktree's path in mono, then problems, a paused debug session (peach pill), connected agents (blue pill).
- Right: Ln/Col, indentation, encoding, line endings, language, the language server (a dot: teal ready, peach starting, pencil failed).

## 5. Other surfaces
- **⌘K palette**: a 620 to 680px card (`--raised`, radius 18, the floating shadow) 62px from the top. A 58px input row (magnifier, the query in JetBrains Mono 16px, the text-search options and an `esc` chip), the kind chips (All, Files, Symbols, Text, Commands) as a segmented control, groups with a 12px 600 muted title and a count, 40 to 44px rows with a 28px glyph square (file glyph, ƒ / C / I symbol glyph tinted by kind, command icon), the match underlined in blue, the location in mono on the right, the shortcut chip for commands. Footer: `↑↓ move`, `↵ open`, `⇥ next kind`, and the prefixes.
- **Dialogs** (a row's values, a JSON value): the palette's card; JSON as a foldable tree (keys blue, strings peach, numbers peach, literals lavender).
- **Database and Redis**: query results in a grid below the editor; Redis types as small mono badges (STR peach, HASH blue, LIST teal, SET lavender, ZSET pencil, STRM and JSON neutral).

## 6. Icon
`icon/longhand-icon-night.svg` (default; `build/icon.svg` in the app) and `icon/longhand-icon-paper.svg` (for light docks), both 1024×1024 on the macOS grid (an 824px tile at a 100px inset, radius 186). The mark is a cursive "l" on handwriting-practice lines, ending in a text caret. The empty editor shows the mark, faint, with the caret blinking.
