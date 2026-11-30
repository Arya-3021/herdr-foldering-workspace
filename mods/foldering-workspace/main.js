// Foldering Workspace: a sidebar of folders with their sessions, tab headers per area and a status bar.
// The sidebar copy is the controller: it
// rebuilds the "foldering-columns" block of the layout whenever the shown space or tab changes.
//
// RULES FOR ANYONE EDITING THIS FILE (sidebar clicks froze twice on 2026-11-18):
// 1. Never loop a layout pass straight back into itself while waiting for Herdr to apply
//    something (space.select, tab.select, layout.set). Herdr's data only changes between
//    renders, so an immediate retry spins hundreds of passes and then one hangs forever,
//    after which no click works. Wait for the next render instead (see pendingFocus).
// 2. Keep the watchdog in schedule(): a pass running longer than STUCK_MS is dropped so
//    clicks keep working even if a host call never answers. Fired events: shared
//    "foldering.watchdog". If that list grows, find the stuck stage there before changing code.
// 3. After any edit, simulate a click on a session in a space that is NOT shown and check
//    that the terminals switch (herdr-app ls / status, layouts/foldering.json terminals).
import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  spaces, panes, agents, terminals, focused, layout, theme, props, home, run,
  shared, setShared, nextCommand, checking, exec, openOverlay,
  closeOverlay, pickFolder, setAgentOrder, setBadge, setWindowTitle, readTextFile,
  writeTextFile, appHome, machines, settings,
} from "herdr";
import { normalize, persisted, groupIds, sideOf, select, move, reposition, splitSession, neighbor } from "./model.js";
import { buildGroups, arrangePreview } from "./layout.js";
import { currentDrag, beginDrag, hoverDrag, endDrag, cancelDrag, captureDrag, targetDrag, expireDrag } from "./drag.js";
import { dropRegions, dropTarget, previewBox, sidebarRegions, sidebarTarget } from "./drop.js";
import {sessionAvatar} from "./avatars.js";

// Every program runs with this window's HERDR_APP_HOME, so herdr-app and the helper
// scripts talk to the window this layout is in, never to another open Herdr window.
const own = (program, args = [], options) => exec("env", [`HERDR_APP_HOME=${appHome()}`, program, ...args], options);
const STORE = "foldering.groups.v1", ACTION = "foldering.action.v1";
const FILE_PANELS = "workspace.files.panels.v1";
const DOCUMENTS = "workspace.files.documents.v1";
function isStandalone(space) {return Boolean(space && allSessions(space).length <= 1);}
const STUCK_MS = 12000, FOCUS_WAIT_MS = 5000;
const C = {bg: "#1b2129", text: "#e1e6ee", muted: "#929dab", dim: "#697584", hover: "#242d39", selected: "#303b4b", edge: "#34404f", blue: "#80adff"};
const BAR = "#e5e8eb";
const PALETTE = [
  ["#6d9de5", "#6fbc9b", "#b197df", "#d3ae65", "#db8c91", "#8d9ead"],
  ["#5078c4", "#4f9991", "#9172bd", "#bd8955", "#c2697d", "#66778e"],
  ["#83c5e8", "#9ac99a", "#d1a3da", "#e4ca86", "#e7ac9b", "#b7c5cb"],
  ["#60a8c4", "#91a967", "#aa89c9", "#d49362", "#cf89af", "#9b9290"],
];
const barTheme = () => ({...theme(), chrome: BAR, foreground: "#35414f", muted: "#657180", dim: "#7c8792", hover: "#d7dde3"});
const LABELS = {working: "진행 중", blocked: "응답 필요", done: "완료 · 미확인", idle: "대기"};
function request(action, args = {}) { setShared(ACTION, {action, ...args, token: `${Date.now()}-${Math.random()}`}); }
function allSessions(space) {
  const ids = new Set(space?.tabs.map(t => t.id) ?? []);
  return panes().filter(p => ids.has(p.tab) && p.terminal);
}
function stateFor(space) { return normalize(shared(STORE)?.[space?.id], allSessions(space)); }
function shortPath(path) { const h = home(); return !path ? "" : path === h ? "~" : path.startsWith(h + "/") ? "~" + path.slice(h.length) : path; }
function cleanTitle(text) {
  return (text ?? "").replace(/^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏●○◐◑✳✻✽⏺\s]+/u, "").split(/\s+[|ㅣ｜│]\s+/u)[0].trim();
}
function title(p, s) {
  const tab = s?.tabs.find(t => t.id === p.tab);
  if (tab?.named) return cleanTitle(tab.name);
  const text = cleanTitle(p.title);
  return text || (p.program?.agent ? p.program.name : `터미널 ${tab?.index ?? ""}`);
}
function color(status, t) { return status === "done" ? "#ff5a60" : status === "blocked" ? "#e8b45b" : status === "working" ? t.muted : t.dim; }
function indicator(status, t, id) {
  if (status === "working") return div().id(id);
  return div().id(id).flex_none().w(12).h(16).flex().items_center().justify_center()
    .text_size(12).text_color(color(status, t)).tooltip(LABELS[status] ?? "터미널")
    .child(status === "done" || status === "blocked" ? "●" : "○");
}
function iconButton(id, icon, hint, action, args, dark = false) {
  const t = barTheme();
  return div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(5)
    .text_color(dark ? C.muted : t.muted).cursor_default().tooltip(hint)
    .hover(s => s.bg(dark ? C.hover : t.hover).text_color(dark ? C.text : t.foreground))
    .on_mouse_down("left", (_e, cx) => {cx.stop_propagation(); cancelDrag();})
    .on_click((_e, cx) => {cx.stop_propagation(); request(action, args);})
    .child(svg(`mods/workspace-chrome/${icon}.svg`).size(14));
}
function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) { const found = find(child, id); if (found) return found; }
  return null;
}
function shownTerminals(node, out = []) {
  if (!node || node.hidden) return out;
  if (node.content?.terminal) out.push(node.content.terminal);
  for (const child of node.children ?? []) shownTerminals(child, out);
  return out;
}
function sameTree(a,b) {
  const canonical = value => JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])) : item);
  return canonical(a) === canonical(b);
}

export default class FolderingWorkspace extends View {
  init(_props, cx) {
    this.controller = props()?.role === "sidebar";
    this.lastSignature = ""; this.queued = false; this.pendingFocus = null;
    this.lastAction = shared(ACTION)?.token; this.busy = false;
    this.lastContext = null; this.lastBadge = null; this.lastTitle = null;
    this.hydrated = false;
    this.subagents = [];
    this.stateFile = `${appHome()}/foldering-workspace-state.json`;
    this.stateSnapshot = null;
    if (props()?.role === "drop-layer") {
      this.dragFocus = cx.focus_handle(); this.dragFocus.focus();
      cx.bind_keys([{keystroke:"escape",action:"CancelSessionDrop",context:"WorkspaceDrop"}]);
    }
    if (!this.controller || checking()) return;
    if (!shared(FILE_PANELS)) {
      const active = spaces().find(s => s.active);
      setShared(FILE_PANELS,active ? {[active.id]:!find(layout(),"foldering-files")?.hidden} : {});
    }
    if(!shared("workspace.files.document-layout.v2")) {
      const documents=shared(DOCUMENTS)??{};
      if(Object.keys(documents).length)setShared(FILE_PANELS,{...(shared(FILE_PANELS)??{}),...Object.fromEntries(Object.keys(documents).map(id=>[id,true]))});
      setShared("workspace.files.document-layout.v2",true);
    }
    cancelDrag();
    // Keep our softer blur after macOS creates the window and startup restores its layout.
    cx.spawn(async () => {
      try {
        const result = await own("python3",[`${appHome()}/mods/foldering-workspace/scripts/background-blur.py`,"--startup"]);
        if (result.code !== 0) setShared("foldering.blur-error",result.stderr || result.stdout);
        else setShared("foldering.blur-error",null);
      } catch (e) {setShared("foldering.blur-error",String(e));}
    });
    this.hydration = new Promise(resolve => {this.didHydrate = resolve;});
    cx.spawn(async cx => {
      try {
        // macOS excludes ancestors from pgrep unless the refresh helper opts in.
        await own("python3",[`${appHome()}/mods/foldering-workspace/scripts/terminal-refresh.py`]);
        this.stateSnapshot = await readTextFile(this.stateFile);
        if (this.stateSnapshot) setShared(STORE, {...(shared(STORE) ?? {}), ...JSON.parse(this.stateSnapshot)});
      } catch (e) { this.error(e); }
      finally { this.hydrated = true; this.didHydrate(); cx.notify(); }
    });
    cx.timer.every(30000, cx => { if (agents().length) cx.notify(); });
    this.refreshSubagents(cx);
    cx.timer.every(4000,cx => this.refreshSubagents(cx));
    // Re-check a click still waiting for its terminal, and let the watchdog in schedule
    // drop a layout pass that never finished.
    cx.timer.every(1000, cx => { if (this.pendingFocus || (this.queued && Date.now() - this.queuedAt > STUCK_MS)) cx.notify(); });
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        this.enqueue({action:command},cx).catch(e => this.error(e)).finally(() => cx.notify());
      }
    });
  }

  enqueue(action,cx) {
    const task = (this.commandQueue ?? Promise.resolve()).then(async () => {
      await this.hydration;
      await this.act(action,cx);
    });
    this.commandQueue = task.catch(() => {});
    return task;
  }

  error(e) {
    setShared("foldering.last-error",{message:String(e),stack:e?.stack ?? null,time:Date.now()});
    if (this.lastError === String(e)) return;
    this.lastError = String(e);
    openOverlay({mod: "confirm", kind: "dialog", width: 440, height: 200,
      props: {title: "작업을 완료하지 못했습니다", detail: String(e), command: {name: "overlay.close"}}});
  }
  save(space, state) {
    const current = shared(STORE) ?? {}, next = Object.fromEntries(Object.entries(current).map(([id,s])=>[id,persisted(s)]));
    next[space.id] = persisted(state);
    if (JSON.stringify(current) !== JSON.stringify(next)) setShared(STORE,next);
  }
  context(spaceId) {
    const s = spaces().find(s => spaceId ? s.id === spaceId : s.active);
    return s ? {s, sessions: allSessions(s), state: stateFor(s)} : null;
  }
  choose(s, p, state) {
    select(state, p.pane); this.save(s, state);
    if (!s.active) run("space.select", {id: s.id});
    run("tab.select", {id: p.tab});
    this.pendingFocus = p.terminal; this.pendingAt = Date.now();
  }

  hover(target, event, cx, vertical = false) {
    hoverDrag(target, event, vertical);
    if (currentDrag()) cx.stop_propagation();
  }

  sidebarDropModel(drag) {
    const scale=settings().zoom??1,viewport=globalThis.window.viewport_size();
    const size=shared("workspace.sidebar.viewport")??{};
    const width=size.width??(find(layout(),"sidebar")?.size?.px??274)*scale;
    const bounds={x:0,y:46*scale,width,height:size.height??Math.max(0,viewport.height-160*scale)};
    const entries=spaces().map(s=>{
      const state=stateFor(s),order=groupIds(state).flatMap(side=>state.groups[side]);
      return {space:s.id,machine:s.machine??"",side:state.side,ungrouped:isStandalone(s),
        collapsed:!isStandalone(s) && Boolean(shared("foldering.folders.collapsed")?.[s.id]),
        rows:allSessions(s).sort((a,b)=>order.indexOf(a.pane)-order.indexOf(b.pane)).map(p=>({id:p.pane,side:sideOf(state,p.pane)}))};
    });
    return sidebarRegions(entries,bounds,scale,drag);
  }

  sessionDropTarget(regions,sidebar,point,drag) {
    const machine=spaces().find(s=>s.id===drag?.space)?.machine??"";
    const target=sidebarTarget(sidebar,point,machine);
    if(target)return target;
    const body=dropTarget(regions,point),active=spaces().find(s=>s.active);
    return body && active && (active.machine??"")===machine ? {...body,space:active.id,area:"body"}:null;
  }

  commitSessionDrop(drag,target) {
    if(!drag || !target)return;
    this.lastClick=null;
    if(target.ungrouped) {
      request("move-workspace",{space:drag.space,pane:drag.id,target:"__ungrouped__"});return;
    }
    if(drag.space!==target.space) {
      request("move-workspace",{space:drag.space,pane:drag.id,target:target.space,relative:target.id,
        after:target.after,side:target.side,split:target.split,direction:target.direction});
    } else request("drop-session",{space:drag.space,pane:drag.id,side:target.side,target:target.id,
      after:target.after,split:target.split,direction:target.direction});
  }

  sidebarDrop(event,cx) {
    const drag=currentDrag();
    if(drag?.kind!=="session") {cancelDrag();return;}
    const distance=Math.max(Math.abs(event.position.x-drag.start.x),Math.abs(event.position.y-drag.start.y));
    const target=sidebarTarget(this.sidebarDropModel(drag),event.position,spaces().find(s=>s.id===drag.space)?.machine??"");
    const ended=endDrag(cx);
    if(distance>=5 || drag.moving)this.commitSessionDrop(ended,target);
  }

  sidebarHover(event,cx) {
    const drag=currentDrag();
    if(drag?.kind!=="session" || drag.overlay)return;
    if(Math.max(Math.abs(event.position.x-drag.start.x),Math.abs(event.position.y-drag.start.y))<5)return;
    targetDrag(sidebarTarget(this.sidebarDropModel(drag),event.position,spaces().find(s=>s.id===drag.space)?.machine??""),true);
    cx.stop_propagation();
  }

  beginSessionDrag(target,event,cx) {
    const started = beginDrag(target,event,cx);
    setShared("workspace.drag-error",null);
    // Native terminal bodies own pointer events. Track only this active gesture
    // until the transparent drop surface takes over, without repaint polling.
    cx.spawn(async cx => {
      for (;;) {
        await cx.sleep(30);
        const drag = currentDrag();
        if (drag?.time !== started) {expireDrag(started);return;}
        if (drag.overlay) break;
        try {this.dragLayer(cx);} catch (e) {setShared("workspace.drag-error",String(e));expireDrag(started);return;}
      }
      // A release outside the app must never leave a transparent surface stuck.
      await cx.sleep(Math.max(1,20000-(Date.now()-started)));
      expireDrag(started);
    });
  }

  dragLayer(cx) {
    const d = currentDrag();
    if (!d || d.kind !== "session" || d.overlay) return;
    const pointer = globalThis.window.mouse_position();
    if (Math.max(Math.abs(pointer.x-d.start.x),Math.abs(pointer.y-d.start.y)) < 5) return;
    const regions = dropRegions(layout(),globalThis.window.viewport_size(),settings().zoom ?? 1);
    const region = regions.find(r => pointer.x >= r.x && pointer.x <= r.x+r.width && pointer.y >= r.y && pointer.y <= r.y+r.height);
    if (!region || pointer.y < region.y+region.header) return;
    this.lastClick=null;
    const sidebar=this.sidebarDropModel(d);
    const overlay = openOverlay({mod:"foldering-workspace",kind:"popup",frame:"none",at:{x:0,y:0},width:1,height:1,
      props:{role:"drop-layer",regions,sidebar}});
    captureDrag(overlay,this.sessionDropTarget(regions,sidebar,pointer,d));
  }

  dropLayer() {
    const p = props(), d = currentDrag(), regions = p.regions ?? [];
    const target = d?.target, region = target?.area!=="sidebar" && regions.find(r => r.side === target?.side);
    const preview = target?.area==="sidebar" ? target.preview : region && target ? previewBox(region,target) : null;
    const line=target?.area==="sidebar" && !target.folder;
    const viewport = globalThis.window.viewport_size();
    return div().id("workspace-drop-layer").w(viewport.width).h(viewport.height).flex_none().relative().bg("#00000000").cursor_default()
      .track_focus(this.dragFocus).key_context("WorkspaceDrop")
      .on_action("CancelSessionDrop",(_e,cx) => {cx.stop_propagation();cancelDrag();closeOverlay(p.overlay);})
      .on_key_down((e,cx) => {if (e.key === "escape") {cx.stop_propagation();cancelDrag();closeOverlay(p.overlay);}})
      .on_mouse_down("left", (_e,cx) => cx.stop_propagation())
      .on_mouse_move((e,cx) => {cx.stop_propagation();targetDrag(this.sessionDropTarget(regions,p.sidebar,e.position,currentDrag()));})
      .on_mouse_up("left",(e,cx) => {
        const target = this.sessionDropTarget(regions,p.sidebar,e.position,currentDrag()), drag = endDrag(cx);
        this.commitSessionDrop(drag,target);
        closeOverlay(p.overlay);
      })
      .when(Boolean(preview), el => el.child(div().absolute().left(preview.x).top(preview.y).w(preview.width).h(preview.height)
        .rounded(line?0:6).when(!line,el=>el.border_2().border_color("#6d9de5")).bg(line?"#80adff":"#6d9de535")
        .flex().items_center().justify_center()
        .when(target.area!=="sidebar",el=>el.child(div().px(12).py(7).rounded(6).bg("#263748ee").text_color("#ffffff").text_size(12)
          .child(target.split ? ({left:"왼쪽으로 분할",right:"오른쪽으로 분할",up:"위로 분할",down:"아래로 분할"}[target.direction]) : "이 영역의 탭으로 이동")))));
  }

  refreshSubagents(cx) {
    if (this.subagentsLoading) return;
    this.subagentsLoading = true;
    const facts = terminals(), contexts = spaces().flatMap(s => allSessions(s).map(p => {
      const fact = facts.find(t => t.address === p.terminal);
      return {terminal:p.terminal,space:s.id,pane:p.pane,title:title(p,s),pid:fact?.pid,argv:fact?.argv ?? []};
    }));
    cx.spawn(async cx => {
      try {
        const result = await own("python3",[`${appHome()}/mods/foldering-workspace/scripts/subagents.py`,JSON.stringify(contexts)],{timeout:10000});
        if (result.code !== 0) throw new Error(result.stderr);
        const rows = JSON.parse(result.stdout), signature = JSON.stringify(rows);
        if (signature !== this.subagentSignature) {this.subagents = rows; this.subagentSignature = signature; cx.notify();}
        this.subagentError = null;
      } catch (e) {this.subagentError = String(e);}
      finally {this.subagentsLoading = false;}
    });
  }

  subagentPanel() {
    const all = allSessions({tabs:spaces().flatMap(s => s.tabs)}), facts = terminals();
    const native = facts.filter(t => t.parent && t.status).flatMap(t => {
      const parent = all.find(p => p.terminal === t.parent), s = parent && spaces().find(s => s.tabs.some(tab => tab.id === parent.tab));
      return parent && s ? [{id:t.address,name:t.title || t.name || "서브에이전트",label:t.title || t.name || "서브에이전트",status:t.status,updated:t.status_ms ?? t.created_ms,space:s.id,pane:parent.pane,parent:title(parent,s)}] : [];
    });
    const activeSpace = spaces().find(s => s.active), st = stateFor(activeSpace);
    const selectedPane = st.selected[st.side];
    const rows = [...(this.subagents ?? []),...native].filter(a => a.space === activeSpace?.id && a.pane === selectedPane && a.status === "working");
    const collapsed = Boolean(shared("workspace.subagents.collapsed"));
    // Match workspace cards: keep glass outside the card, with the same native
    // font and tint behind the labels as the clear session rows above.
    const tint = shared("space.colors")?.[activeSpace?.id];
    const surface = typeof tint === "string" && tint.startsWith("#") ? tint.slice(0,7)+"55" : "#8d9ead55";
    return v_flex().id("workspace-subagents").flex_none().mx(6).mb(8).py(6).gap(5).rounded(6)
      .bg(surface).border_1().border_color("#ffffff26").font_family("Apple SD Gothic Neo").text_size(11.5).text_color("#f4f6fa")
      .child(h_flex().id("workspace-subagents-toggle").h(25).px(8).gap(7).items_center().cursor_default()
        .on_click(() => setShared("workspace.subagents.collapsed",!collapsed))
        .child(svg(`mods/workspace-chrome/chevron-${collapsed ? "right" : "down"}.svg`).size(10).text_color("#b8c4d2"))
        .child(div().font_bold().text_size(11.5).child("서브에이전트"))
        .child(div().flex_1()).child(div().text_size(10).text_color("#bdc8d6").child(String(rows.length))))
      .when(!collapsed,el => el.child(v_flex().id("workspace-subagents-list").h(Math.max(44,Math.min(240,rows.length*34))).overflow_y_scrollbar().gap(2)
        .when(!rows.length,e => e.child(div().px(9).py(12).text_size(10.5).text_color("#c6d0dc").child("진행 중인 서브에이전트가 없습니다")))
        .children(rows.map(a => h_flex().id(`workspace-subagent-${a.id}`).h(32).flex_none().px(7).gap(8).items_center().rounded(7).cursor_default()
          .tooltip(`${a.label}\n${a.parent} · ${LABELS[a.status] ?? "상태 확인 중"}`)
          .hover(e => e.bg("#ffffff1c"))
          .on_click(() => request("select",{space:a.space,pane:a.pane}))
          .child(svg("mods/workspace-chrome/layers.svg").size(13).flex_none().text_color("#c6d0dc"))
          .child(div().flex_1().min_w(0).truncate().font_medium().text_size(11.5).text_color("#f4f6fa").child(a.name))
            .child(div().flex_none().text_size(10).text_color(a.status === "blocked" || a.status === "done" ? "#ff8b91" : "#c6d0dc")
              .child(a.status === "blocked" ? "답변 필요" : a.status === "working" ? "진행 중" : a.status === "done" ? "완료" : a.status === "unknown" ? "확인 중" : "대기"))))));
  }

  drop(target, event, cx, click = null, vertical = false) {
    hoverDrag(target, event, vertical);
    const d = endDrag(cx);
    if (d && (d.kind !== target.kind || (d.kind === "workspace" && d.space !== target.space))) return;
    if(d?.moving)this.lastClick=null;
    if (d?.moving && d.kind === "session" && d.space !== target.space && d.target) {
      this.commitSessionDrop(d,{...d.target,space:target.space});
      return;
    }
    if (d?.moving && d.target) {
      if (d.kind === "workspace") {
        const list = spaces(), from = list.findIndex(s => s.id === d.id), over = list.findIndex(s => s.id === d.target.id);
        if (from >= 0 && over >= 0 && d.id !== d.target.id) {
          const destination = over + Number(d.target.after) - Number(from < over);
          run("space.move", {id: d.id, index: destination + 1});
        }
      } else request("drop-session", {space: d.space, pane: d.id, side: d.target.side, target: d.target.id, after: d.target.after, split: d.target.split, direction: d.target.direction});
    } else if (click && d?.id === target.id) {
      const twice=d.clickCount===2 && this.lastClick?.id===d.id && Date.now()-this.lastClick.time<600;
      this.lastClick=twice?null:{id:d.id,time:Date.now()};
      if (click.action === "space-select") run(twice?"space.rename":"space.select", {id: click.space});
      else {const {action,...args}=click;request(twice?"rename":action,args);}
    }
  }

  async create(s, side, cx, direction = null) {
    if (this.busy) return;
    this.busy = true;
    try {
      const state = stateFor(s);
      const from = allSessions(s).find(p => p.pane === state.selected[side]) ?? allSessions(s).find(p => p.pane === state.selected[state.side]);
      const args = {space: s.id, folder: from?.cwd || s.folder, focus: false};
      const result = await own("herdr-app",["do", "tab.new", JSON.stringify(args)]);
      if (result.code !== 0) throw new Error(result.stderr || result.stdout);
      const made = JSON.parse(result.stdout);
      const currentSpace = spaces().find(x => x.id === s.id);
      if (!currentSpace) return;
      const all = allSessions(currentSpace);
      const p = all.find(p => p.terminal === made.terminal || p.tab === made.tab);
      if (!p) throw new Error("새 세션을 찾을 수 없습니다. 워크스페이스를 다시 선택해 주세요.");
      const next = stateFor(currentSpace);
      if (direction) splitSession(next, p.pane, side in next.groups ? side : next.side, direction);
      else move(next, p.pane, side);
      this.choose(currentSpace, p, next);
      await this.reconcile(cx);
    } finally { this.busy = false; cx.notify(); }
  }

  async act(a, cx) {
    if (a.action.startsWith("import:")) {
      const file = a.action.slice(7), data = JSON.parse(await readTextFile(file));
      const s = spaces().find(s=>s.id===data.space);
      if (!s) throw new Error("가져올 워크스페이스를 찾을 수 없습니다.");
      this.save(s,normalize(data.state,allSessions(s)));
      if (data.color) setShared("space.colors",{...(shared("space.colors") ?? {}),[s.id]:data.color});
      await this.reconcile(cx);
      setShared("foldering.import.ack",{file,space:s.id,time:Date.now()});
      return;
    }
    if (a.action === "new-space") { run("space.new"); return; }
    if (a.action === "folder-space") {
      const folder = await pickFolder({prompt: "워크스페이스 열기"});
      if (folder) run("space.new", {folder, machine: ""});
      return;
    }
    if (a.action === "settings") {run("app.settings", {section: "look"}); return;}
    if (a.action === "files" || a.action === "files-close") {
      const s = spaces().find(s => a.space ? s.id === a.space : s.active);
      if (!s) return;
      const states = shared(FILE_PANELS) ?? {};
      setShared(FILE_PANELS,{...states,[s.id]:a.action === "files-close" ? false : !states[s.id]});
      await this.reconcile(cx);
      return;
    }
    if (a.action === "gallery") {await exec("open", ["https://herdr.dev/gallery/"]); return;}
    if (a.action === "help") {
      openOverlay({mod: "foldering-workspace", kind: "dialog", width: 560, height: 430, props: {role: "help"}}); return;
    }
    const ctx = this.context(a.space); if (!ctx) {if (a.action === "new") run("space.new"); return;}
    const {s, sessions, state} = ctx;
    if (!a.side && !a.pane && s.active) {
      const actual = sessions.find(p => p.terminal === (this.pendingFocus ?? focused()?.terminal));
      if (actual) select(state,actual.pane);
    }
    const side = a.side ?? state.side;
    const p = sessions.find(p => p.pane === (a.pane ?? state.selected[side]));
    if (a.action === "select" && p) {this.choose(s, p, state); return;}
    if (a.action === "move-workspace" && p) {
      if (!a.target) {
        openOverlay({mod:"foldering-workspace",kind:"popup",width:270,height:300,
          props:{role:"move-menu",space:s.id,pane:p.pane,side}});
        return;
      }
      const ungrouped = a.target === "__ungrouped__";
      if (ungrouped && isStandalone(s)) {
        run("space.move",{id:s.id,index:spaces().length});this.choose(s,p,state);return;
      }
      const targetId = ungrouped ? null : a.target;
      const target = spaces().find(x => x.id === targetId);
      if (!ungrouped && (!target || (target.machine ?? "") !== (s.machine ?? ""))) throw new Error("같은 컴퓨터의 폴더를 선택해 주세요.");
      this.moving = true;
      try {
        const result = await own("python3",[`${appHome()}/mods/foldering-workspace/scripts/session-move.py`,
          JSON.stringify({source:s.id,target:target?.id ?? null,pane:p.pane,terminal:p.terminal,machine:s.machine,ungrouped})]);
        if (result.code !== 0) throw new Error(result.stderr || result.stdout);
        const outcome = JSON.parse(result.stdout);
        if (ungrouped) run("space.move",{id:outcome.space,index:spaces().length});
        const destination = spaces().find(x => x.id === outcome.space);
        const moved = allSessions(destination).find(x => x.terminal === p.terminal);
        if (moved) {
          if(!ungrouped && destination.name==="폴더 없음")run("space.rename",{id:destination.id,name:"워크스페이스"});
          const next=stateFor(destination);
          if(a.split && a.side in next.groups)splitSession(next,moved.pane,a.side,a.direction??"right");
          else if(a.relative && allSessions(destination).some(x=>x.pane===a.relative))reposition(next,moved.pane,sideOf(next,a.relative),a.relative,Boolean(a.after));
          else if(a.side in next.groups)reposition(next,moved.pane,a.side);
          this.choose(destination,moved,next);
        }
        else run("space.select",{id:outcome.space});
      } finally {this.moving = false; cx.notify();}
      return;
    }
    if (a.action === "drop-session" && p) {
      if (a.split) splitSession(state,p.pane,side,a.direction ?? "right");
      else reposition(state,p.pane,side,a.target,a.after);
      this.choose(s,p,state); return;
    }
    if (a.action === "new") {await this.create(s, side, cx); return;}
    if (a.action === "split" || a.action === "split-down") {
      state.zoom = null; this.save(s, state);
      await this.create(s,side,cx,a.action === "split-down" ? "down" : "right");
      return;
    }
    if (["left","right","up","down"].includes(a.action)) {
      const group = neighbor(state,side,a.action);
      const target = group && sessions.find(x => x.pane === state.selected[group]);
      if (target) this.choose(s, target, state); return;
    }
    if (a.action.startsWith("move-")) {
      const direction = a.action.slice(5), group = neighbor(state,side,direction);
      if (p && group) {move(state,p.pane,group); this.choose(s,p,state);}
      else if (p && state.groups[side]?.length > 1) {splitSession(state,p.pane,side,direction === "up" || direction === "down" ? "down" : "right"); this.choose(s,p,state);}
      return;
    }
    if (a.action === "next" || a.action === "prev" || /^select-\d$/.test(a.action)) {
      const ids = state.groups[state.side];
      const i = a.action.startsWith("select-") ? Number(a.action.slice(7)) - 1 :
        (ids.indexOf(state.selected[state.side]) + (a.action === "next" ? 1 : ids.length - 1)) % ids.length;
      const next = sessions.find(x => x.pane === ids[i]); if (next) this.choose(s, next, state); return;
    }
    if (a.action === "rename" && p) {this.pendingFocus=null;run("tab.rename", {id: p.tab}); return;}
    if (a.action === "zoom") {state.zoom = state.zoom ? null : side; this.save(s, state); return;}
    if (a.action === "close" && p) {
      if (p.program?.agent || p.status === "working" || p.status === "blocked") {
        openOverlay({mod: "confirm", kind: "dialog", width: 440, height: 210,
          props: {title: "세션을 닫을까요?", detail: `${title(p, s)}\n이 세션에서 실행 중인 프로세스가 종료됩니다.`, command: {name: "pane.close", args: {pane: p.pane}}}});
      } else run("pane.close", {pane: p.pane});
      return;
    }
  }

  async reconcile(cx) {
    this.reconcileAgain = true;
    if (this.reconcileTask) return await this.reconcileTask;
    const id = this.reconcileGen = (this.reconcileGen ?? 0) + 1;
    const task = (async () => {
      // A pass dropped by the watchdog stops here instead of racing the new one.
      while (this.reconcileAgain && id === this.reconcileGen) {this.reconcileAgain = false; this.stage = "flush"; await this.flushLayout(cx); this.stage = "idle";}
    })();
    this.reconcileTask = task;
    try {await task;} finally {if (this.reconcileTask === task) this.reconcileTask = null;}
  }

  async flushLayout(cx) {
    if (!this.hydrated || this.moving || !this.modelsReady()) return;
    const spacesNow = spaces(), current = shared(STORE) ?? {}, next = {};
    const liveSpaces=new Set(spacesNow.map(space=>space.id));
    for(const key of [FILE_PANELS,DOCUMENTS]) {
      const saved=shared(key)??{},kept=Object.fromEntries(Object.entries(saved).filter(([id])=>liveSpaces.has(id)));
      if(Object.keys(kept).length!==Object.keys(saved).length)setShared(key,kept);
    }
    for (const s of spacesNow) next[s.id] = normalize(current[s.id], allSessions(s));
    const s = spacesNow.find(s => s.active);
    let tree;
    if (s) {
      const st = next[s.id], sessions = allSessions(s), f = focused();
      // An external native command (e.g. a notification) may select a hidden session.
      const tab = s.tabs.find(t => t.active)?.id;
      const context = `${s.id}/${tab}`;
      const nativeChanged = this.lastContext !== null && this.lastContext !== context;
      const target = this.pendingFocus ? sessions.find(p => p.terminal === this.pendingFocus) :
        nativeChanged ? sessions.find(p => p.tab === tab) : sessions.find(p => p.terminal === f?.terminal);
      if (target) select(st, target.pane);
      this.lastContext = context;
      tree = JSON.parse(JSON.stringify(layout()));
      const block = find(tree,"foldering-columns");
      if (!block) return;
      Object.assign(block,buildGroups(st,sessions,block));
      delete block.hidden;
    } else {
      tree = JSON.parse(JSON.stringify(layout()));
      const block = find(tree,"foldering-columns");
      if (block) {Object.assign(block,buildGroups(normalize(null,[]),[],block)); delete block.hidden;}
    }
    tree.toast = "foldering-toast";
    const files = find(tree,"foldering-files");
    if (files) files.hidden = !Boolean(s && shared(FILE_PANELS)?.[s.id]);
    const content = find(tree,"foldering-content");
    let document = find(tree,"foldering-document");
    if (content && !document) {
      document = {id:"foldering-document",type:"block",size:{px:600},min:360,max:1000,hidden:true,
        background:"#ffffff",content:{mod:"foldering-document",props:{}}};
      const index = content.children.findIndex(node => node.id === "foldering-files");
      content.children.splice(index < 0 ? content.children.length : index+1,0,document);
    }
    if(content && document) {
      const documentIndex=content.children.findIndex(node=>node.id==="foldering-document"),filesIndex=content.children.findIndex(node=>node.id==="foldering-files");
      if(documentIndex>=0 && filesIndex>=0 && documentIndex<filesIndex) {
        content.children.splice(documentIndex,1);
        content.children.splice(content.children.findIndex(node=>node.id==="foldering-files")+1,0,document);
      }
    }
    if (document) {
      const file = s && shared(DOCUMENTS)?.[s.id];
      document.hidden = !file;
      if (file) document.content = {mod:"foldering-document",props:{...file,space:s.id}};
    }
    const balancePanels=!shared("workspace.files.sizing.v4"),savedSizes=shared("workspace.preview.sizes")??{};
    const panelSizes=arrangePreview(tree,layout(),savedSizes,balancePanels);
    const flat = Object.fromEntries(Object.entries(next).map(([id,state])=>[id,persisted(state)]));
    if (JSON.stringify(current) !== JSON.stringify(flat)) setShared(STORE,flat);
    const snapshot = JSON.stringify(flat);
    if (snapshot !== this.stateSnapshot) {
      this.stage = "write";
      await writeTextFile(this.stateFile,snapshot,this.stateSnapshot);
      this.stateSnapshot = snapshot;
    }
    if (!sameTree(tree,layout())) {
      this.stage = "layout.set";
      // The script bridge limits argument nesting; the CLI accepts the full split tree.
      const result = await own("herdr-app",["do","layout.set",JSON.stringify({layout:tree})], {timeout: 10000});
      if (result.code !== 0) throw new Error(result.stderr || result.stdout);
    }
    if(JSON.stringify(panelSizes)!==JSON.stringify(savedSizes))setShared("workspace.preview.sizes",panelSizes);
    if(balancePanels)setShared("workspace.files.sizing.v4",true);
    if (this.reconcileAgain) return;
    if (this.pendingFocus) {
      const shown = new Set(shownTerminals(layout()));
      if (shown.has(this.pendingFocus)) {run("pane.focus",{terminal:this.pendingFocus}); this.pendingFocus = null;}
      else if (!terminals().some(t => t.address === this.pendingFocus) || Date.now() - (this.pendingAt ?? 0) > FOCUS_WAIT_MS) this.pendingFocus = null;
      // Otherwise wait. Retrying here at once spun hundreds of passes before the space switch
      // landed and then hung every later click (2026-11-18). The switch re-renders the
      // sidebar, and that render schedules the next pass.
    }
  }

  schedule(cx) {
    if (!this.hydrated || !this.modelsReady()) return;
    const action = shared(ACTION);
    const signature = JSON.stringify([spaces().map(s => [s.id, s.active, s.tabs.map(t => [t.id, t.active])]),
      panes().map(p => [p.pane, p.terminal, p.tab]), focused()?.terminal, shared(STORE), shared(FILE_PANELS), shared(DOCUMENTS), action?.token,
      // While a click waits for its terminal to appear, a layout change must start another pass.
      this.pendingFocus ? [this.pendingFocus, shownTerminals(layout())] : null]);
    if (this.queued && Date.now() - this.queuedAt > STUCK_MS) {
      // A pass that never finished used to block every later click until a reload.
      // Only this rare event is logged (shared "foldering.watchdog"), so normal clicks write nothing.
      setShared("foldering.watchdog", [...(shared("foldering.watchdog") ?? []).slice(-19),
        {at: Date.now(), stuckMs: Date.now() - this.queuedAt, stage: this.stage ?? null, pendingFocus: this.pendingFocus ?? null}]);
      this.queued = false; this.reconcileTask = null; this.reconcileAgain = false;
      this.reconcileGen = (this.reconcileGen ?? 0) + 1; this.commandQueue = null; this.pendingFocus = null;
      this.lastSignature = "";
    }
    if (signature === this.lastSignature || this.queued) return;
    const gen = this.scheduleGen = (this.scheduleGen ?? 0) + 1;
    this.lastSignature = signature; this.queued = true; this.queuedAt = Date.now();
    cx.spawn(async cx => {
      try {
        if (action?.token && action.token !== this.lastAction) {this.lastAction = action.token; await this.enqueue(action, cx);}
        await this.reconcile(cx);
      } catch (e) {this.error(e);}
      finally {if (gen === this.scheduleGen) this.queued = false; cx.notify();}
    });
  }

  modelsReady() {
    const sources = machines(), all = panes();
    if (!sources.length || sources.some(m => m.layout !== "ready")) return false;
    return spaces().every(s => s.tabs.every(t => all.filter(p => p.tab === t.id).length === t.panes));
  }

  sidebar(cx) {
    const ss = spaces(), all = agents(),drag=currentDrag();
    if (!checking()) {
      this.schedule(cx);
      setAgentOrder(ss.flatMap(s => {
        const st = stateFor(s), order = groupIds(st).flatMap(group => st.groups[group]);
        return all.filter(a => a.space === s.id).sort((a,b) => order.indexOf(a.pane)-order.indexOf(b.pane)).map(a => a.address);
      }));
      const count = all.filter(a => a.status === "done" || a.status === "blocked").length;
      const badge = count ? String(count) : null;
      if (badge !== this.lastBadge) {this.lastBadge = badge; setBadge(badge);}
      const active = ss.find(s => s.active), name = `${isStandalone(active) ? "세션" : active?.name ?? "워크스페이스"} · Herdr`;
      if (name !== this.lastTitle) {this.lastTitle = name; setWindowTitle(name);}
    }
    return v_flex().id("foldering-sidebar").relative().size_full().min_h(0).bg("#05070a8c").border_r(1).border_color("#ffffff25").font_family("Apple SD Gothic Neo").text_color("#f4f6fa").text_size(12)
      .on_mouse_move((e,cx)=>this.sidebarHover(e,cx))
      .on_mouse_up("left", (e,cx) => this.sidebarDrop(e,cx))
      .on_hover((hovered,cx) => {if (!hovered) this.dragLayer(cx);})
      .child(h_flex().h(46).flex_none().pl(84).pr(8).items_center().gap(3)
        .child(div().flex_1())
        .child(iconButton("foldering-folder", "folder-plus", "프로젝트 폴더 열기", "folder-space", {}, true))
        .child(iconButton("foldering-space-new", "plus", "새 워크스페이스  ⌘N", "new-space", {}, true)))
      .child(v_flex().id("foldering-workspace-list").flex_1().min_h(0).overflow_y_scrollbar().px(6).gap(8)
        .on_size_change(size=>{if(JSON.stringify(shared("workspace.sidebar.viewport"))!==JSON.stringify(size))setShared("workspace.sidebar.viewport",size);})
        .children(ss.map(s => this.workspaceFolder(s)))
        .when(!ss.length, el => el.child(div().p(12).text_color(C.muted).child("+ 버튼으로 워크스페이스를 만들어보세요"))))
      .child(this.subagentPanel())
      .when(drag?.moving && drag.target?.ungrouped && !drag.overlay,el=>el.child(div().absolute().left(6).right(6).top(drag.target.preview.y).h(2).bg(C.blue)));
  }

  workspaceFolder(s) {
    const facts = terminals(), st = stateFor(s), drag = currentDrag(), ungrouped = isStandalone(s);
    const order = groupIds(st).flatMap(group => st.groups[group]);
    const sessions = allSessions(s).sort((a,b) => order.indexOf(a.pane)-order.indexOf(b.pane));
    const raw = shared("space.colors")?.[s.id], picked = raw?.startsWith("#") ? raw : raw ? theme()[raw] : null;
    const tint = picked?.startsWith("#") ? picked.slice(0,7) : picked;
    const hoverTint = tint ?? "#8d9ead";
    const collapsed = !ungrouped && Boolean(shared("foldering.folders.collapsed")?.[s.id]);
    const wsTarget = {kind: "workspace", space: s.machine ?? "", id: s.id};
    const overWorkspace = drag?.moving && drag.kind === "workspace" && drag.target?.id === s.id && drag.id !== s.id;
    const sessionFolder = {kind:"session",space:s.id,side:st.side,folder:true};
    const overSessionFolder = drag?.moving && drag.kind === "session" && drag.target?.folder && drag.target?.space === s.id;
    const row = v_flex().id(`foldering-space-${s.id}`).relative().rounded(6).pb(collapsed ? 0 : 7)
      .when(!ungrouped, el => el.bg(tint ? tint + (s.active ? "55" : "40") : s.active ? "#b9cce526" : "#ffffff0d").border_1().border_color("#ffffff26"))
      .when(!ungrouped && overSessionFolder,el=>el.border_color(C.blue))
      .when(Boolean(overWorkspace), el => el.child(div().absolute().left(0).right(0).h(2).bg(C.blue).when(drag.target.after, e => e.bottom(0)).when(!drag.target.after, e => e.top(0))));
    if (!ungrouped) row.child(h_flex().id(`foldering-space-select-${s.id}`).h(36).px(8).gap(6).items_center().rounded(5).cursor_default().tooltip(s.folder)
      .hover(el => el.bg(hoverTint+"28"))
      .on_mouse_down("left", (e, cx) => {
        beginDrag(wsTarget,e,cx);
      })
      .on_mouse_move((e, cx) => this.hover(currentDrag()?.kind === "session" ? sessionFolder : wsTarget, e, cx, true))
      .on_mouse_up("left", (e, cx) => currentDrag()?.kind === "session" ? this.drop(sessionFolder,e,cx,null,true) : this.drop(wsTarget, e, cx, {action: "space-select", space: s.id}, true))
      .on_mouse_down("right", () => openOverlay({mod: "foldering-workspace", kind: "popup", width: 250, height: 325, props: {role: "space-menu", space: s.id}}))
      .child(div().id(`workspace-fold-${s.id}`).size(18).flex_none().flex().items_center().justify_center().cursor_default().text_color(C.muted)
        .on_mouse_down("left", (_e, cx) => {cx.stop_propagation(); cancelDrag();})
        .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => {cx.stop_propagation(); setShared("foldering.folders.collapsed", {...(shared("foldering.folders.collapsed") ?? {}), [s.id]: !collapsed});})
        .child(svg(`mods/workspace-chrome/chevron-${collapsed ? "right" : "down"}.svg`).size(11)))
      .child(div().flex_1().truncate().font_bold().text_size(11.5).text_color("#f4f6fa").child(s.name)));

    if (collapsed) return row;
    row.child(v_flex().gap(ungrouped ? 4 : 2).pb(ungrouped ? 0 : 5).children(sessions.map(p => {
          const status = p.status ?? "idle", tone = status === "blocked" ? "#ed7d84" : status === "done" ? "#ff5a60" : "#b5c0ce";
          const tab = s.tabs.find(t => t.id === p.tab), f = facts.find(t => t.address === p.terminal), side = sideOf(st,p.pane);
          const rawTitle = cleanTitle(tab?.named ? tab.name : p.title);
          const prefix = `${s.name} · `;
          const name = (rawTitle.startsWith(prefix) ? rawTitle.slice(prefix.length) : rawTitle) || `${p.program?.agent ? "작업" : "터미널"} ${tab?.index ?? ""}`;
          const since = f?.status_ms ?? (status === "working" ? tab?.working_since : tab?.changed_at) ?? f?.created_ms;
          const minutes = since ? Math.max(0,Math.floor((Date.now()-since)/60000)) : 0;
          const elapsed = minutes < 1 ? "<1m" : minutes < 60 ? `${minutes}m` : `${Math.floor(minutes/60)}h`;
          const target = {kind: "session", space: s.id, id: p.pane, side,sidebar:true};
          const over = drag?.moving && drag.kind === "session" && drag.target?.id === p.pane && drag.id !== p.pane;
          const selected = s.active && st.selected[st.side] === p.pane;
          return h_flex().id(`foldering-session-${p.pane}`).relative().h(32).pl(7).pr(9).gap(6).items_center().rounded(5).cursor_default()
            .when(ungrouped, el => el.bg("#8d9ead55"))
            .when(selected, el => el.bg(tint ? tint+"80" : "#303b4b"))
            .when(status === "blocked", el => el.bg("#ed7d841c").border_1().border_color("#ed7d8459"))
            .hover(el => el.bg(hoverTint+(selected ? "a0" : "38")))
            .when(drag?.moving && drag.id === p.pane, el => el.opacity(0.5))
            .when(Boolean(over), el => el.child(div().absolute().left(20).right(0).h(2).bg(C.blue).when(drag.target.after, e => e.bottom(0)).when(!drag.target.after, e => e.top(0))))
            .on_mouse_down("left", (e,cx) => this.beginSessionDrag(target,e,cx))
            .on_mouse_move((e,cx) => this.hover(target,e,cx,true))
            .on_mouse_up("left", (e,cx) => this.drop(target,e,cx,{action:"select",space:s.id,pane:p.pane},true))
            .on_mouse_down("right", () => openOverlay({mod:"foldering-workspace",kind:"popup",width:240,height:320,props:{role:"menu",space:s.id,pane:p.pane,side}}))
            .child(sessionAvatar(p))
            .child(div().id(`workspace-task-name-${p.pane}`).flex_1().min_w(0).truncate().font_medium().text_size(11.5).text_color(status === "working" ? "#f4f6fa" : "#a6afbb").tooltip(name)
              .when(status === "working", el => el.loop("opacity",{from:0.3,to:1,period:1800,easing:"ease-in-out"})).child(name))
            .when(status === "blocked", el => el.child(div().flex_none().text_size(9).font_medium().text_color("#ffb7bb").child("답변 필요")))
            .child(div().flex_none().font_medium().text_size(10.5).text_color(status === "working" ? "#d7dfe9" : "#a3adba").child(elapsed))
            .child(div().id(`workspace-task-state-${p.pane}`).w(13).h(16).flex_none().flex().items_center().justify_center().text_size(13).text_color(tone).tooltip(LABELS[status])
              .child(status === "working" ? "" : status === "blocked" ? "!" : status === "done" ? "●" : "○"));
        })));
    return row;
  }

  spaceMenu() {
    const t = theme(), p = props(), selected = shared("space.colors")?.[p.space];
    const apply = color => {
      const colors = {...(shared("space.colors") ?? {})};
      if (color) colors[p.space] = color; else delete colors[p.space];
      setShared("space.colors", colors); closeOverlay(p.overlay);
    };
    const item = (id, label, action) => div().id(id).h(31).px(9).flex().items_center().rounded(5).cursor_default().hover(el => el.bg(t.hover)).on_click(action).child(label);
    return v_flex().w_full().p(9).gap(5).bg(t.popover).text_size(12).text_color(t.foreground)
      .child(div().px(4).py(5).font_semibold().child("워크스페이스 색상"))
      .child(v_flex().gap(7).px(4).py(5).children(PALETTE.map(row => h_flex().gap(8).children(row.map(color => div().id(`space-tint-${color}`).size(25).rounded(6).bg(color).border_2().border_color(selected === color ? t.foreground : color).cursor_default().tooltip(color).on_click(() => apply(color)))))))
      .child(item("workspace-color-clear", "색상 초기화", () => apply(null)))
      .child(div().my(2).h(1).bg(t.border))
      .child(item("workspace-rename", "이름 바꾸기", () => {closeOverlay(p.overlay); run("space.rename", {id: p.space});}))
      .child(item("workspace-close", "워크스페이스 닫기", () => {closeOverlay(p.overlay); run("space.close", {id: p.space});}));
  }

  tabs(side) {
    const t = barTheme(), s = spaces().find(s => s.active), st = stateFor(s), sessions = allSessions(s), drag = currentDrag();
    const groupTarget = {kind: "session", space: s?.id, side};
    const splitTarget = {kind:"session",space:s?.id,side,split:true,direction:"right"};
    const groupOver = drag?.moving && drag.target?.space === s?.id && drag.target?.side === side;
    return h_flex().id(`foldering-tabs-${side}`).relative().size_full().min_w(0).bg(BAR).border_b(1).border_color(t.border).gap(4).items_center().px(5).text_size(11)
      .on_hover((hovered,cx) => {if (!hovered) this.dragLayer(cx);})
      .on_mouse_move((e, cx) => this.hover(groupTarget, e, cx))
      .on_mouse_up("left", (e, cx) => this.drop(groupTarget, e, cx))
      .when(Boolean(groupOver), el => el.border_b(2).border_color(t.accent))
      .child(div().flex_none().px(5).text_size(9).font_semibold().text_color(st.side === side ? t.accent : t.dim).child(String(groupIds(st).indexOf(side)+1)))
      .child(h_flex().id(`foldering-tab-scroll-${side}`).flex_1().min_w(0).h_full().gap(2).items_center().overflow_x_scrollbar()
        .children((st.groups[side] ?? []).map(id => {
          const p = sessions.find(p => p.pane === id); if (!p) return div();
          const active = st.selected[side] === id;
          const target = {kind: "session", space: s.id, id, side};
          const over = drag?.moving && drag.target?.id === id && drag.id !== id;
          return h_flex().id(`foldering-tab-${id}`).relative().flex_none().min_w(80).max_w(240).h(29).px(8).gap(5).items_center().rounded(4).cursor_default()
            .when(active, el => el.bg("#ffffff").border_1().border_color(st.side === side ? t.accent : "#9aa8b8"))
            .when(!active, el => el.hover(e => e.bg(t.hover)))
            .when(drag?.moving && drag.id === id, el => el.opacity(0.5))
            .when(Boolean(over), el => el.child(div().absolute().top(0).bottom(0).w(2).bg(t.accent).when(drag.target.after, e => e.right(0)).when(!drag.target.after, e => e.left(0))))
            .on_mouse_down("left", (e, cx) => this.beginSessionDrag(target,e,cx))
            .on_mouse_move((e, cx) => this.hover(target, e, cx))
            .on_mouse_up("left", (e, cx) => this.drop(target, e, cx, {action: "select", space: s.id, pane: id}))
            .on_mouse_down("right", () => openOverlay({mod: "foldering-workspace", kind: "popup", width: 240, height: 320, props: {role: "menu", space: s.id, pane: id, side}}))
            .child(indicator(p.status, t, `foldering-tab-state-${id}`))
            .child(div().id(`foldering-tab-name-${id}`).max_w(170).truncate().text_color(active ? t.foreground : t.muted)
              .when(p.status === "working", el => el.loop("opacity",{from:0.3,to:1,period:1800,easing:"ease-in-out"})).child(title(p, s)))
            .child(div().id(`foldering-tab-close-${id}`).px(3).text_color(t.dim).hover(el => el.text_color(t.foreground))
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => {cx.stop_propagation(); request("close", {space: s.id, pane: id});}).child("×"));
        })))
      .child(iconButton(`foldering-add-${side}`, "plus", "이 영역에 새 탭  ⌘T", "new", {side}))
      .child(div().id(`foldering-drag-split-${side}`).size(25).flex_none().flex().items_center().justify_center().text_color(t.muted).cursor_default().tooltip("현재 영역을 오른쪽으로 분할  ⌘D")
        .on_mouse_down("left", (_e, cx) => {cx.stop_propagation(); cancelDrag();})
        .on_click(() => request("split",{side}))
        .on_mouse_move((e, cx) => this.hover(splitTarget,e,cx))
        .on_mouse_up("left", (e, cx) => {if (currentDrag()?.moving) this.drop(splitTarget,e,cx);})
        .child(svg("mods/workspace-chrome/panel-right.svg").size(14)))
      .child(iconButton(`foldering-zoom-${side}`, "square", "영역 확대·복원  ⌘⇧Enter", "zoom", {side}));
  }

  empty(side) {
    const t = theme(), s = spaces().find(s => s.active);
    return v_flex().size_full().items_center().justify_center().gap(12).bg(t.background).text_color(t.dim).text_size(12)
      .child(div().text_size(17).text_color(t.muted).child(s ? "이 영역에 세션을 열어보세요" : "워크스페이스를 만들어보세요"))
      .child(div().child(s ? "각 영역의 탭은 독립적으로 전환됩니다" : "프로젝트별로 세션을 모아두세요"))
      .child(div().id(`foldering-empty-${side}`).px(16).py(9).rounded(6).border_1().border_color(t.border).text_color(t.accent).cursor_default()
        .hover(e => e.bg(t.hover)).on_click(() => request(s ? "new" : "folder-space", {side})).child(s ? "+ 새 세션" : "+ 프로젝트 폴더 열기"));
  }

  toolbar() {
    const t = barTheme(), s = spaces().find(s => s.active);
    const st=stateFor(s),selected=allSessions(s).find(p=>p.pane===st.selected[st.side]);
    const filesOpen = !find(layout(), "foldering-files")?.hidden;
    return h_flex().size_full().px(12).items_center().gap(8).bg(BAR).text_size(11)
      .child(div().font_semibold().text_color(t.foreground).child(isStandalone(s) && selected ? title(selected,s) : s?.name ?? "Herdr"))
      .child(div().flex_1().truncate().text_color(t.dim).child(shortPath(isStandalone(s) ? selected?.cwd : s?.folder)))
      .child(div().text_color(t.dim).child("⌘T 새 탭   ⌘D 좌우 분할"))
      .child(h_flex().id("foldering-toolbar-files").h(26).px(7).gap(5).items_center().rounded(4).text_color(t.muted).cursor_default().tooltip("⌘⇧E")
        .hover(el => el.bg(t.hover))
        .on_mouse_down("left", (_e, cx) => {cx.stop_propagation(); cancelDrag();})
        .on_click((_e, cx) => {cx.stop_propagation(); request("files");})
        .child(svg("mods/workspace-chrome/files.svg").size(13))
        .child(filesOpen ? "파일 접기" : "파일 펼치기"))
      .child(iconButton("foldering-toolbar-help", "terminal", "단축키와 사용법", "help", {}));
  }

  status() {
    const t = barTheme(), aa = agents(), working = aa.filter(a => a.status === "working").length, blocked = aa.filter(a => a.status === "blocked").length;
    return h_flex().size_full().px(10).items_center().gap(12).bg(BAR).text_size(10).text_color(t.dim)
      .child(div().child(`${spaces().filter(s=>!isStandalone(s)).length} 워크스페이스`))
      .child(div().text_color(color("working", t)).child(`${working} 진행 중`))
      .child(div().text_color(blocked ? color("blocked", t) : t.dim).child(`${blocked} 응답 필요`))
      .child(div().flex_1()).child(div().max_w(320).truncate().child(shortPath(focused()?.cwd)));
  }

  menu() {
    const t = theme(), p = props();
    const s = spaces().find(s=>s.id===p.space), st=stateFor(s);
    const entries = [["이름 바꾸기", "rename"], ["이 영역에 새 탭", "new"], ["오른쪽으로 분할", "split"], ["아래로 분할", "split-down"],
      ...(neighbor(st,p.side,"left") ? [["왼쪽 영역으로 이동","move-left"]] : []),
      ...(neighbor(st,p.side,"right") ? [["오른쪽 영역으로 이동","move-right"]] : []),
      ["다른 폴더로 이동…", "move-workspace"], ["영역 확대·복원", "zoom"], ["세션 닫기", "close"]];
    return v_flex().w_full().p(5).bg(t.popover).text_size(12).text_color(t.foreground)
      .children(entries.map(([label, action]) => div().id(`foldering-menu-${action}`).h(30).px(10).flex().items_center().rounded(4).cursor_default()
        .hover(e => e.bg(t.hover)).on_click(() => {closeOverlay(p.overlay); request(action, {space: p.space, pane: p.pane, side: p.side});}).child(label)));
  }

  moveMenu() {
    const t = theme(), p = props(), source = spaces().find(s => s.id === p.space);
    const targets = spaces().filter(s => s.id !== p.space && (s.machine ?? "") === (source?.machine ?? ""));
    return v_flex().w_full().p(8).gap(5).bg(t.popover).text_size(12).text_color(t.foreground).cursor_default()
      .child(div().px(8).py(6).font_semibold().child("이동할 폴더"))
      .child(div().id("foldering-move-ungrouped").h(34).px(8).flex().items_center().rounded(5).cursor_default()
        .text_color(isStandalone(source) ? t.dim : t.foreground).hover(el=>el.bg(t.hover))
        .on_click(()=>{closeOverlay(p.overlay);if (!isStandalone(source)) request("move-workspace",{space:p.space,pane:p.pane,target:"__ungrouped__"});})
        .child("폴더 없음"))
      .child(div().h(1).bg(t.border))
      .child(v_flex().id("foldering-move-folders").h(Math.max(42,Math.min(238,targets.length*34))).overflow_y_scrollbar()
        .children(targets.map(s => h_flex().id(`foldering-move-space-${s.id}`).h(34).flex_none().px(8).gap(8).items_center().rounded(5).cursor_default()
          .hover(el => el.bg(t.hover)).on_click(() => {closeOverlay(p.overlay); request("move-workspace",{space:p.space,pane:p.pane,target:s.id});})
          .child(svg("mods/foldering-workspace/folder-filled.svg").size(12).text_color(t.muted))
          .child(div().flex_1().truncate().child(s.name))))
        .when(!targets.length, el => el.child(div().p(8).text_color(t.muted).child("이동할 다른 폴더가 없습니다."))));
  }

  help() {
    const t = theme(), rows = [["⌘N", "새 워크스페이스"], ["⌘T", "현재 영역에 새 탭"], ["⌘D / ⌘⇧D", "현재 영역을 오른쪽 / 아래로 계속 분할"], ["⌘⇧E", "오른쪽 파일 트리 열기·닫기"], ["드래그", "탭 순서 변경 · 영역 이동 · 워크스페이스 순서 변경"], ["⌃Tab / ⌃⇧Tab", "현재 영역의 다음·이전 탭"], ["⌘1 … ⌘9", "현재 영역의 탭 선택"], ["⌘⌥ 방향키", "해당 방향의 영역으로 이동"], ["⌘⌥⇧ 방향키", "현재 탭을 해당 방향으로 이동"], ["⌘⇧Enter", "현재 영역 확대·복원"], ["⌘W", "현재 세션 닫기"]];
    return v_flex().size_full().p(22).gap(10).bg(t.popover).text_color(t.foreground).text_size(12)
      .child(h_flex().items_center().child(div().flex_1().text_size(18).font_semibold().child("워크스페이스 사용법"))
        .child(div().id("foldering-help-close").cursor_default().on_click(() => closeOverlay(props()?.overlay)).child("×")))
      .child(div().text_color(t.muted).child("기본은 전체 화면 · ⌘D로 분할 · 빈 영역은 자동으로 접힙니다"))
      .children(rows.map(([key, text]) => h_flex().gap(16).child(div().w(160).text_color(t.accent).child(key)).child(div().child(text))))
      .child(div().pt(8).text_size(11).text_color(t.muted).child("이름이 흐려졌다 선명해짐: 진행 중   ·   빨간 점: 미확인 완료   ·   노랑: 응답 필요\n완료 세션을 확인하면 빨간 점이 사라집니다. 상태 보고를 지원하는 에이전트에서 동작합니다."));
  }

  render(cx) {
    const p = props() ?? {};
    if (p.role === "sidebar") return this.sidebar(cx);
    if (p.role === "tabs") return this.tabs(p.side);
    if (p.role === "toolbar") return this.toolbar();
    if (p.role === "status") return this.status();
    if (p.role === "menu") return this.menu();
    if (p.role === "space-menu") return this.spaceMenu();
    if (p.role === "drop-layer") return this.dropLayer();
    if (p.role === "move-menu") return this.moveMenu();
    if (p.role === "help") return this.help();
    return this.empty(p.side ?? "right");
  }
}
