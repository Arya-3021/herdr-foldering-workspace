// Groups contain tabs; the binary tree describes how the groups share the screen.
export const SIDES = ["left", "right"]; // Existing installations' first two group ids.
function leaves(tree, out = []) {
  if (tree?.group) out.push(tree.group);
  else for (const child of tree?.children ?? []) leaves(child, out);
  return out;
}
export function groupIds(state) {
  return [...new Set([...leaves(state.tree), ...Object.keys(state.groups)])].filter(id => id in state.groups);
}
function prune(tree, groups, seen = new Set()) {
  if (tree?.group) {
    if (!(tree.group in groups) || seen.has(tree.group)) return null;
    seen.add(tree.group); return {group: tree.group};
  }
  const children = (tree?.children ?? []).map(child => prune(child, groups, seen)).filter(Boolean);
  if (!children.length) return null;
  if (children.length === 1) return children[0];
  return {id: tree.id, direction: tree.direction === "down" ? "down" : "right", ...(tree.origin ? {origin: tree.origin} : {}),
    ...(typeof tree.ratio === "number" ? {ratio: Math.max(0.01,Math.min(0.99,tree.ratio))} : {}), children};
}
function tidy(state) {
  for (const id of Object.keys(state.groups)) if (!state.groups[id].length) {
    delete state.groups[id]; delete state.selected[id];
  }
  if (!Object.keys(state.groups).length) {state.groups.left = []; state.selected.left = null;}
  state.tree = prune(state.tree, state.groups);
  const known = new Set(leaves(state.tree));
  for (const id of Object.keys(state.groups)) if (!known.has(id)) {
    state.tree = state.tree ? {id: `split-recovered-${id}`, direction: "right", children: [state.tree, {group: id}]} : {group: id};
  }
  if (!(state.side in state.groups)) state.side = groupIds(state)[0];
  if (!(state.zoom in state.groups)) state.zoom = null;
  return state;
}
export function normalize(saved, sessions, defaultSide = "left") {
  const live = new Set(sessions.map(p => p.pane)), seen = new Set();
  let tree = saved?.tree ?? null;
  if (typeof tree === "string") {try {tree = JSON.parse(tree);} catch {tree = null;}}
  const state = {groups: {}, selected: {}, side: saved?.side ?? defaultSide, zoom: saved?.zoom ?? null,
    tree, nextGroup: Math.max(3, saved?.nextGroup ?? 3)};
  for (const [group, panes] of Object.entries(saved?.groups ?? {[defaultSide]: []})) {
    state.groups[group] = [];
    for (const id of panes) if (live.has(id) && !seen.has(id)) {state.groups[group].push(id); seen.add(id);}
  }
  if (!(state.side in state.groups)) state.side = Object.keys(state.groups)[0] ?? defaultSide;
  state.groups[state.side] ??= [];
  for (const p of sessions) if (!seen.has(p.pane)) state.groups[state.side].push(p.pane);
  for (const group of Object.keys(state.groups)) {
    const old = saved?.selected?.[group];
    state.selected[group] = state.groups[group].includes(old) ? old : state.groups[group][0] ?? null;
  }
  return tidy(state);
}
export function persisted(state) {return {...state,tree:typeof state.tree === "string" ? state.tree : JSON.stringify(state.tree)};}
export function visibleSides(state) { return state.zoom ? [state.zoom] : groupIds(state); }
export function sideOf(state, id) { return groupIds(state).find(group => state.groups[group].includes(id)) ?? state.side; }
export function select(state, id) {
  const group = sideOf(state,id);
  if (state.groups[group]?.includes(id)) {state.side = group; state.selected[group] = id; if (state.zoom) state.zoom = group;}
  return state;
}
function insert(tree, source, group, direction) {
  if (tree?.group === source) return {id: `split-${group}`, origin: source,
    direction: direction === "up" || direction === "down" ? "down" : "right",
    children: direction === "left" || direction === "up" ? [{group},{group:source}] : [{group:source},{group}]};
  if (tree?.children) return {...tree, children: tree.children.map(child => insert(child,source,group,direction))};
  return tree;
}
export function move(state, id, to) {
  if (!groupIds(state).some(group => state.groups[group].includes(id))) return state;
  if (!(to in state.groups)) {
    state.groups[to] = []; state.selected[to] = null;
    state.tree = insert(state.tree, state.side, to, "right");
  }
  for (const group of Object.keys(state.groups)) {
    state.groups[group] = state.groups[group].filter(x => x !== id);
    if (state.selected[group] === id) state.selected[group] = state.groups[group][0] ?? null;
  }
  state.groups[to].push(id); state.selected[to] = id; state.side = to;
  if (state.zoom) state.zoom = to;
  return tidy(state);
}
export function splitSession(state, id, source = state.side, direction = "right") {
  if (!(source in state.groups)) return state;
  let group;
  if (source === "left" && !("right" in state.groups)) group = "right";
  else {do {group = `group-${state.nextGroup++}`;} while (group in state.groups);}
  state.groups[group] = []; state.selected[group] = null;
  state.tree = insert(state.tree,source,group,direction);
  state.zoom = null;
  return move(state,id,group);
}
export function reposition(state, id, to, target = null, after = false) {
  if (!(to in state.groups)) return state;
  if (id === target) return select(state,id);
  move(state,id,to);
  state.groups[to] = state.groups[to].filter(x => x !== id);
  const at = state.groups[to].indexOf(target);
  state.groups[to].splice(at < 0 ? state.groups[to].length : at + Number(after),0,id);
  return state;
}
export function neighbor(state, source, direction) {
  const boxes = {};
  function walk(tree, x, y, w, h) {
    if (tree.group) {boxes[tree.group] = {x:x+w/2, y:y+h/2, w, h}; return;}
    const [first,second] = tree.children;
    if (tree.direction === "down") {walk(first,x,y,w,h/2); walk(second,x,y+h/2,w,h/2);}
    else {walk(first,x,y,w/2,h); walk(second,x+w/2,y,w/2,h);}
  }
  walk(state.tree,0,0,1,1);
  const from = boxes[source]; if (!from) return null;
  const horizontal = direction === "left" || direction === "right", sign = direction === "left" || direction === "up" ? -1 : 1;
  const axis = horizontal ? "x" : "y", cross = horizontal ? "y" : "x";
  return Object.entries(boxes).filter(([id,b]) => id !== source && (b[axis]-from[axis])*sign > 0.0001)
    .sort(([,a],[,b]) => (Math.abs(a[axis]-from[axis])+Math.abs(a[cross]-from[cross])*4) - (Math.abs(b[axis]-from[axis])+Math.abs(b[cross]-from[cross])*4))[0]?.[0] ?? null;
}
