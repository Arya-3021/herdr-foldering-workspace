// A lazy file browser for the focused pane's folder, with bounded read-only previews.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, shared, setShared, pickFolder, run, checking, appHome, notify } from "herdr";

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  const pinned = shared("workspace.files.roots")?.[space?.id];
  return { cwd: pinned?.cwd || pane?.cwd || f?.cwd || space?.folder, on: pinned ? pinned.on : on, space: space?.id };
}
const key = () => JSON.stringify(location());
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000;
function previewKind(path) {
  return /\.(html?)$/i.test(path ?? "") ? "html" : /\.(md|markdown)$/i.test(path ?? "") ? "markdown" : null;
}

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows") return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(10000, cx => this.refresh(cx));
  }

  watch(root, cx) {
    if (this.on || this.watched === root) return;
    this.watched = root;
    const context = this.context;
    cx.spawn(async cx => {
      try { while (this.context === context) {
        const pending = watchFolder(root); this.pendingWatch = pending;
        const changed = await pending;
        if (this.pendingWatch === pending) this.pendingWatch = null;
        await cx.sleep(500);
        if (this.current(context)) {
          this.refresh(cx);
          if (this.file && changed.some(path => path === root || path === `${root}/${this.file}`)) this.show(this.file, cx, this.mode);
        }
      } }
      catch { if (this.context === context) this.watched = null; }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? `${root}/${path}` : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    if (next !== this.context?.key) {
      this.pendingWatch?.cancel(); this.pendingWatch = null;
      if (this.context) this.saved.set(this.context.key, { folders: this.folders, file: this.file, mode:this.mode });
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.show(null); this.watched = null; this.error = null; this.limited = false;
      this.loading = false;
      if (saved?.file) this.show(saved.file, cx, saved.mode);
    }
    if (!cwd || this.loading) return;
    const context = this.context;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        const marks = {};
        if (top?.code === 0) {
          // Writes nothing under .git (index lock, fsmonitor cookie): the folder watch would refresh again.
          const status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd, on }).catch(() => null);
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[`${top.stdout.trim()}/${entry.slice(3)}`] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        }
        if (!this.current(context)) return;
        this.marks = marks; this.error = null; this.watch(cwd, cx);
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally { if (this.context === context) this.loading = false; cx.notify(); }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  show(path, cx, mode = null) {
    if (path && previewKind(path) === "markdown" && mode !== "source") {this.openDocument(path,cx);return;}
    this.code?.release(); this.code = null; this.file = path; this.fileError = null; this.previewText = null;
    this.mode = mode ?? "source";
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(`${root}/${path}`, { on });
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
        this.previewText = text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text;
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true,
          value: this.previewText,
          font_family: settings().font_family, font_size: 12,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      } catch { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  openDocument(path,cx) {
    const space=spaces().find(s=>s.active);if(!space || !path)return;
    setShared("workspace.files.documents.v1",{...(shared("workspace.files.documents.v1")??{}),[space.id]:{file:`${this.root}/${path}`,root:this.root,on:this.on,mode:"markdown"}});
    setShared("workspace.files.panels.v1",{...(shared("workspace.files.panels.v1")??{}),[space.id]:true});
    this.show(null);cx?.notify();
  }

  openHTML(path, cx) {
    if (this.openingHTML) return;
    const root = this.root, on = this.on;
    this.openingHTML = true;
    cx.spawn(async cx => {
      try {
        if (on) throw new Error("원격 HTML은 파일을 내려받은 뒤 브라우저에서 열어 주세요.");
        const result = await exec("env",[`HERDR_APP_HOME=${appHome()}`,"python3",`${appHome()}/mods/foldering-files/scripts/html-preview.py`,JSON.stringify({root,path:`${root}/${path}`})],{timeout:10000});
        if (result.code !== 0) throw new Error(result.stderr || result.stdout);
      } catch (error) { notify({title:"HTML을 열지 못했습니다",body:String(error),level:"error"}); }
      finally {this.openingHTML = false;cx.notify();}
    });
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[`${this.root}/${path}`];
      out.push(h_flex().id(`file-${path}`).min_w(0).w_full().h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(5).cursor_default().hover(s => s.bg(t.hover))
        .when(this.file === path, el => el.bg(t.selected))
        .tooltip(`${this.root}/${path}`)
        .drag_paths([`${this.root}/${path}`], {on: this.on})
        .on_click((_e, cx) => entry.dir ? this.toggle(path, cx) : this.show(path, cx))
        .child(entry.dir ? svg(`mods/foldering-files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/foldering-files/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .when(!entry.dir && Boolean(previewKind(path)), el => el.child(div().id(`files-view-${path}`).flex_none().px(5).py(2).rounded(3)
          .border_1().border_color(t.border).text_size(10).text_color(t.accent).cursor_default().hover(e => e.bg(t.hover))
          .tooltip(previewKind(path) === "html" ? "브라우저에서 HTML 화면 보기" : "Markdown 문서로 보기")
          .on_mouse_down("left",(_e,cx) => cx.stop_propagation())
          .on_click((_e,cx) => {cx.stop_propagation();if (previewKind(path) === "html") this.openHTML(path,cx);else this.show(path,cx,"markdown");})
          .child(previewKind(path) === "html" ? "HTML 보기" : "MD 보기")))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  render(cx) {
    if (!checking() && key() !== this.context?.key) this.refresh(cx);
    const t = theme();
    const pinned = shared("workspace.files.roots")?.[spaces().find(s => s.active)?.id];
    const button = (id, text, hint, action) => div().id(id).px(5).py(3).rounded(4).cursor_default().tooltip(hint).hover(el => el.bg("#d7dde3")).on_click(action).child(text);
    return v_flex().id("files").size_full().min_w(0).min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(12)
      .child(h_flex().h(38).flex_none().px(10).gap(5).items_center().bg("#e5e8eb").text_color("#35414f").border_b(1).border_color(t.border)
        .child(div().flex_1().font_semibold().child("파일"))
        .child(button("files-follow", pinned ? "고정" : "따라가기", "현재 터미널의 작업 폴더 따라가기", (_e, cx) => this.pin(null, cx)))
        .child(button("files-choose", "…", "다른 폴더 열기", (_e, cx) => cx.spawn(async cx => {const folder = await pickFolder({prompt: "파일 트리 폴더 선택"}); if (folder) this.pin({cwd: folder, on: null}, cx);})))
        .child(button("files-hide", "×", "파일 트리 닫기  ⌘⇧E", () => run("foldering-workspace.files-close"))))
      .child(h_flex().h(34).flex_none().px(8).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().id("files-up").w(18).cursor_default().text_color(t.muted).tooltip("상위 폴더").on_click((_e, cx) => {
          const root = (this.root ?? "").replace(/[\\/]+$/, ""), index = Math.max(root.lastIndexOf("/"), root.lastIndexOf("\\"));
          if (index >= 0) this.pin({cwd: index === 0 ? "/" : index === 2 && /^[a-z]:/i.test(root) ? root.slice(0, 3) : root.slice(0, index), on: this.on}, cx);
        }).child("↑"))
        .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.muted).tooltip(this.root ?? "").child(this.root ?? ""))
        .child(div().id("files-copy-root").px(4).cursor_default().text_color(t.dim).tooltip("폴더 전체 경로 복사").on_click((_e, cx) => {if (this.root) cx.write_to_clipboard(this.root);}).child("⧉")))
      .child(v_flex().id("files-tree").flex_1().min_w(0).min_h(0).overflow_y_scrollbar().p(6).children(this.rows("", 0, [], t))
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("폴더당 500개, 전체 5,000개까지 표시"))))
      .when(Boolean(this.file), el => el.child(v_flex().h(320).min_h(100).flex_none().border_t(1).border_color(t.border)
        .child(h_flex().h(34).flex_none().px(9).gap(6).items_center().bg(t.chrome)
          .child(div().flex_1().min_w(0).truncate().text_size(10.5).tooltip(`${this.root}/${this.file}`).child(this.file))
          .when(previewKind(this.file) === "html", el => el.child(button("files-preview-html","HTML 보기","브라우저에서 HTML 화면 보기",(_e,cx) => this.openHTML(this.file,cx))))
          .when(previewKind(this.file) === "markdown", el => el.child(button("files-preview-mode",this.mode === "markdown" ? "원문" : "MD 보기","문서 / 원문 전환",(_e,cx) => this.show(this.file,cx,this.mode === "markdown" ? "source" : "markdown"))))
          .child(div().id("files-copy-path").px(5).cursor_default().text_color(t.muted).tooltip("파일 전체 경로 복사").on_click((_e, cx) => cx.write_to_clipboard(`${this.root}/${this.file}`)).child("⧉"))
          .child(div().id("files-preview-close").px(5).cursor_default().text_color(t.muted).on_click((_e, cx) => {this.show(null); cx.notify();}).child("×")))
        .child(this.mode === "markdown" && this.previewText !== null
          ? TextView.markdown(`files-markdown-${this.root}/${this.file}`,this.previewText).selectable(true).scrollable(true).p(12).flex_1().min_h(0)
          : this.code ? Editor.new(this.code).flex_1().min_h(0) : div().p(12).text_color(t.dim).child(this.fileError || "파일 읽는 중…"))));
  }

  pin(value, cx) {
    const space = spaces().find(s => s.active); if (!space) return;
    const roots = {...(shared("workspace.files.roots") ?? {})};
    if (value) roots[space.id] = value; else delete roots[space.id];
    setShared("workspace.files.roots", roots); this.refresh(cx); cx.notify();
  }

  close() { this.pendingWatch?.cancel(); this.code?.release(); }
}
