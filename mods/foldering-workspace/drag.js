import {shared, setShared, closeOverlay, spaces} from "herdr";
const KEY = "foldering.drag.v1";
export function currentDrag() {
  const d = shared(KEY);
  return d && Date.now() - d.time < 20000 ? d : null;
}
export function beginDrag(source, event, cx) {
  cx.stop_propagation();
  cancelDrag();
  const started = Date.now();
  setShared(KEY, {...source, start: event.position, startBounds:event.bounds, clickCount: event.click_count, target: null, moving: false, time: started});
  return started;
}
export function captureDrag(overlay, target = null) {
  const d = currentDrag();
  if (d) setShared(KEY,{...d,moving:true,overlay,target});
}
export function targetDrag(target, moving = false) {
  const d = currentDrag();
  if (d && ((moving && !d.moving) || JSON.stringify(d.target) !== JSON.stringify(target))) setShared(KEY,{...d,moving:d.moving||moving,target});
}
export function hoverDrag(target, event, vertical = false) {
  const d = currentDrag();
  if (!d || d.kind !== target.kind) return;
  if (d.space !== target.space) {
    if(d.kind !== "session")return;
    const all=spaces(),source=all.find(s=>s.id===d.space),destination=all.find(s=>s.id===target.space);
    if(!source || !destination || (source.machine??"") !== (destination.machine??""))return;
  }
  const distance = Math.max(Math.abs(event.position.x-d.start.x), Math.abs(event.position.y-d.start.y));
  if (!d.moving && distance < 5) return;
  const after = target.id && event.local_position && event.bounds
    ? vertical ? event.local_position.y > event.bounds.height/2 : event.local_position.x > event.bounds.width/2 : false;
  const next = {...target, after: Boolean(after)};
  if (!d.moving || JSON.stringify(d.target) !== JSON.stringify(next)) setShared(KEY, {...d, moving: true, target: next});
}
export function endDrag(cx) {
  const d = currentDrag();
  setShared(KEY, null);
  if (d?.overlay) closeOverlay(d.overlay);
  cx.stop_propagation();
  return d;
}
export function cancelDrag() {
  const d = shared(KEY);
  if (d) {setShared(KEY,null); if (d.overlay) closeOverlay(d.overlay);}
}

export function expireDrag(started) {
  if (shared(KEY)?.time === started) cancelDrag();
}
