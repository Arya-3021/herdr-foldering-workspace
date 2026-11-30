# Foldering Workspace

A light, glassy workspace where every project is a folder in the sidebar and every agent session is a row inside it. Pick a row and its terminal opens in the main area; split the main area into as many areas as you like, each with its own tab bar. A request history panel, a file tree and a document reader open on the right when you need them. The interface text is Korean.

![Foldering Workspace](preview.png)

## What you see

Left to right:

- **Sidebar**, 273px (drag 190 to 460). Dark glass (`#05070a8c` over the window blur), a 1px `#ffffff25` right edge, Apple SD Gothic Neo 12px, text `#f4f6fa`.
  - Top row, 46px, left padding 84px for the macOS window buttons: **Open project folder** (folder-plus icon) and **New workspace** (plus icon), 26px buttons on the right.
  - **Folder cards**, one per Herdr space, 8px apart. Rounded 6px, 1px `#ffffff26` border. Background is the folder's color at `55` alpha when it is the shown space, `40` otherwise; with no color, `#b9cce526` shown or `#ffffff0d`. Header row 36px: a chevron that folds the card, then the folder name, bold 11.5px. A space with a single session draws no card: just its row on a `#8d9ead55` background.
  - **Session rows**, 32px: the program's icon (20px, Herdr's `icons/claude.svg`, `icons/codex.svg`, or a terminal glyph), the session name (11.5px), time in the current state (`<1m`, `12m`, `3h`, 10.5px) and a state mark. The selected row takes the folder color at `80` alpha (`#303b4b` without a color).
  - **Sub-agent card** at the bottom, in the shown folder's color at `55` alpha: a "서브에이전트" header with a count, folding on click, then 32px rows for every sub-agent of the selected session that is still working (list 44 to 240px, scrolls).
- **Main column**, white:
  - **Toolbar**, 40px, `#e5e8eb`: the shown folder's name (semibold), its path with `~` for home, the hint "⌘T 새 탭   ⌘D 좌우 분할", a **파일 펼치기 / 파일 접기** button and a help button. A 96px **History** toggle sits at its right end.
  - **Areas**: the terminals, split right or down in any tree. Each area has a 38px `#e5e8eb` tab bar: the area's number (accent color when it has focus), its tabs (29px, 80 to 240px wide; the active tab is white with a 1px accent border, `#9aa8b8` when the area is not focused), then **+** (new tab here), split right and zoom buttons. Dividers are 1px `#b9c2cc`. An empty area says "이 영역에 세션을 열어보세요" with a **+ 새 세션** button.
  - **History panel** (hidden at start, 260px, 300 to 720): every request sent to the agent in the selected session, newest first, grouped by day. Clicking one opens it large with tabs for summary, reply, steps, changed files and the sent text.
  - **Files** (hidden at start, 220px, 180 to 340) and **document reader** (320 to 1000px): a lazy tree of the focused session's folder; Markdown opens in the reader (rendered or source), HTML opens in the browser.
  - **Status bar**, 25px `#e5e8eb`, 10px: "N 워크스페이스", "N 진행 중", "N 응답 필요", and the focused terminal's folder on the right.

The window has no title bar, a transparent background with a soft blur, the `paper` light and `graphite` dark themes, and 10px terminal padding.

## How it behaves

- **Agent status** in the sidebar: *working* names pulse (opacity 0.3 to 1 over 1.8s) and read `#f4f6fa`; *blocked* rows get a `#ed7d841c` fill, a `#ed7d8459` border, a small "답변 필요" label and a `!`; *done* (not yet seen) shows a `#ff5a60` dot; *idle* shows a hollow ring and the name dims to `#a6afbb`. The tab bars use the same marks. The Dock badge counts done plus blocked agents; the window title is "<folder> · Herdr".
- **Click** a session row or tab to show it (switching space if needed). **Double-click** renames it; double-click a folder header renames the folder. **Right-click** a row or tab: rename, new tab here, split right / down, move to the left / right area, move to another folder, zoom, close. **Right-click** a folder: 24 colors (4 rows of 6), reset color, rename, close.
- **Drag** rows and tabs: reorder them, drop on another area's tab bar to move there, drop near an area's edge (outer 25%) to split it, drop on another folder to move the live terminal into that space, drop below the last folder to give the session its own space. Drag folder headers to reorder folders. A blue line or box shows where it will land; Esc cancels.
- Closing a session that runs an agent asks first.
- **Keys** (in `keys.json`, layout section): ⌘T new tab in this area, ⌘D / ⌘⇧D split right / down, ⌘W close, ⌃Tab / ⌃⇧Tab next / previous tab, ⌘1 to ⌘9 pick a tab, ⌘⌥ arrows go to the neighbouring area, ⌘⌥⇧ arrows move the tab there, ⌘⇧Enter zoom, F2 rename, ⌘⇧E files.
- Areas and tab order are kept per space across restarts.

## Built from

- **Layout** `layouts/foldering-workspace.json` (cloned from `main` 0.1.16): `root` row of `sidebar` (block, `foldering-workspace` role `sidebar`) and `foldering-main` column: `foldering-toolbar-row` (toolbar block + `foldering-requests` role `toggle`), `foldering-content` row (`foldering-columns`, `requests-panel`, `foldering-preview` row of `foldering-files` and `foldering-document`), `foldering-status`. `toast` is `foldering-toast`.
- **Mods**
  - `foldering-workspace`: roles `sidebar` (the controller), `toolbar`, `tabs` (with `side`), `empty`, `status`, and popups `menu`, `space-menu`, `move-menu`, `drop-layer`, `help`. The sidebar copy rebuilds the `foldering-columns` block with `herdr-app do layout.set` whenever the shown space, tab or grouping changes; groups live in `shared("foldering.groups.v1")` and in `<app home>/foldering-workspace-state.json`.
  - `foldering-requests`: the History panel and its detail dialog, based on Over9k's timeline (herunan/herdr-over9k, MIT, see `LICENSE.over9k`).
  - `foldering-files`, `foldering-document`, `foldering-toast` (a clone of `toast` that shows the agent's icon).
  - Shipped mods it uses: `workspace-chrome` (icons), `confirm`.
- **Programs it runs**: `herdr-app` (`do tab.new`, `do layout.set`, `status`, `ls`), `hc connect` (moving a terminal between spaces), `python3` scripts in `mods/foldering-workspace/scripts/` and `mods/foldering-files/scripts/`, `git` (file status), `open`. `herdr-app` and the scripts run through `env HERDR_APP_HOME=<this window's home>`, so with two Herdr windows open each copy only changes its own window.
  - `subagents.py` reads Claude Code's own files under `~/.claude` (sessions, subagents, workflows) to list working sub-agents. Read only.
  - `session-move.py` moves a terminal to another space through the core's layout document, with a backup in `<app home>/backups/session-moves/`.
  - `background-blur.py` sets the window blur radius to 12 (Herdr draws 50) through a private macOS WindowServer call.
  - `terminal-refresh.py` switches to `main` and back once after the app reconnects to the core, so terminals repaint.
  - `html-preview.py` serves an HTML file's folder on `127.0.0.1` so its relative files load, and opens it in the browser.
  - `foldering-requests/reader.py` reads Claude Code and Codex conversation files, and calls `claude -p` with your own login (no API key, no tools) to write short request titles and summaries. Turn that off with props `{"summaries": false}` on the panel.

## Watch out

- macOS first: the blur helper, `open`, `pgrep` and the Apple SD Gothic Neo font are macOS. The file tree also has a Windows path.
- Mod names and the layout's block ids must match: the controller finds `foldering-columns`, `foldering-content`, `foldering-files`, `foldering-document` and `foldering-preview` by id.
- Never retry a layout pass straight away while Herdr applies a change; wait for the next render (see the rules at the top of `foldering-workspace/main.js`). A watchdog drops a pass stuck over 12s.
- Helper scripts write only outside the mod folders (app home), so writing never hot-reloads a mod.
- Sub-agent rows come from Claude Code's file layout and may need updates when Claude Code changes it.
- `python3` must be on your PATH.

## Done when

- `herdr-app check` passes for each of the five mods, and `layout.switch foldering-workspace` shows the sidebar, toolbar, one area and the status bar.
- Each space appears as a folder card with its sessions; clicking a session in another space switches to it and its terminal shows.
- ⌘D splits the current area and the new area gets its own tab bar; dragging a tab to another area moves it there.
- Dragging a session onto another folder moves the live terminal into that space.
- ⌘⇧E opens the file tree; clicking a Markdown file opens it in the reader.
- The History toggle opens the panel with the selected agent's requests.
