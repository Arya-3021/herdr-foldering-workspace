// Match the native layout's allocations so a drag can target terminal bodies too.
export function dropRegions(root, viewport, scale = 1) {
  const regions = [];
  function walk(node, box) {
    if (!node || node.hidden) return;
    const header = node.children?.find(c => c.content?.mod === "foldering-workspace" && c.content.props?.role === "tabs");
    if (header) {
      regions.push({...box,side:header.content.props.side,header:(header.size?.px ?? 38)*scale});
      return;
    }
    const children = node.children?.filter(c => !c.hidden) ?? [];
    if (!children.length) return;
    const horizontal = node.type === "row", border = (node.border?.width ?? 0)*scale;
    const inner = {x:box.x+border,y:box.y+border,width:box.width-2*border,height:box.height-2*border};
    const gap = Math.max(node.divider?.width ?? 0,node.gap ?? 0)*scale;
    const length = (horizontal ? inner.width : inner.height)-gap*(children.length-1);
    const fixed = children.reduce((n,c)=>n+(c.size?.px ?? 0)*scale,0);
    const weights = children.reduce((n,c)=>n+(c.size?.px === undefined ? c.size?.weight ?? 1 : 0),0);
    let offset = 0;
    for (const child of children) {
      const size = child.size?.px !== undefined ? child.size.px*scale : Math.max(0,length-fixed)*(child.size?.weight ?? 1)/(weights || 1);
      walk(child,{x:inner.x+(horizontal ? offset : 0),y:inner.y+(horizontal ? 0 : offset),width:horizontal ? size : inner.width,height:horizontal ? inner.height : size});
      offset += size+gap;
    }
  }
  walk(root,{x:0,y:0,width:viewport.width,height:viewport.height});
  return regions;
}

export function dropTarget(regions, point) {
  const r = regions.find(r => point.x >= r.x && point.x <= r.x+r.width && point.y >= r.y && point.y <= r.y+r.height);
  if (!r) return null;
  if (point.y < r.y+r.header) return {side:r.side,split:false};
  const bodyY = r.y+r.header, bodyH = Math.max(1,r.height-r.header);
  const x = (point.x-r.x)/r.width, y = (point.y-bodyY)/bodyH;
  const distances = [[x,"left"],[1-x,"right"],[y,"up"],[1-y,"down"]].sort((a,b)=>a[0]-b[0]);
  const edge = distances[0];
  return edge[0] < 0.25 ? {side:r.side,split:true,direction:edge[1]} : {side:r.side,split:false};
}

export function previewBox(region, target) {
  const box = {x:region.x,y:region.y+region.header,width:region.width,height:region.height-region.header};
  if (!target.split) return box;
  if (target.direction === "left" || target.direction === "right") {
    box.width /= 2;
    if (target.direction === "right") box.x += box.width;
  } else {
    box.height /= 2;
    if (target.direction === "down") box.y += box.height;
  }
  return box;
}

// Sidebar rows and the spaces between them are all drop targets. Anchor the
// content to the pressed row's actual box, so scrolling does not shift targets.
export function sidebarRegions(entries, bounds, scale = 1, anchor = null) {
  const regions = [];
  let y = bounds.y;
  for (const entry of entries) {
    const border = entry.ungrouped ? 0 : scale;
    const x = bounds.x + 6*scale + border, width = bounds.width - 12*scale - 2*border;
    y += border;
    if (!entry.ungrouped) {
      regions.push({x,y,width,height:36*scale,space:entry.space,machine:entry.machine,side:entry.side,folder:true});
      y += 36*scale;
    }
    if (!entry.collapsed) {
      for (let i=0;i<entry.rows.length;i++) {
        const row=entry.rows[i];
        regions.push({x,y,width,height:32*scale,space:entry.space,machine:entry.machine,side:row.side,id:row.id});
        y += 32*scale + (i<entry.rows.length-1 ? (entry.ungrouped?4:2)*scale : 0);
      }
      y += (entry.ungrouped?0:5)*scale + 7*scale;
    }
    y += border + 8*scale;
  }
  const source=anchor?.sidebar && regions.find(row=>row.id===anchor.id && row.space===anchor.space);
  const offset=source && anchor.startBounds ? anchor.startBounds.y-source.y : 0;
  return {bounds,endY:y-8*scale+offset,regions:regions.map(row=>({...row,y:row.y+offset}))};
}

export function sidebarTarget(model, point, machine = "") {
  if (!model) return null;
  const b=model.bounds;
  if(point.x<b.x || point.x>b.x+b.width || point.y<b.y || point.y>b.y+b.height)return null;
  if(point.y>=model.endY)return {ungrouped:true,area:"sidebar",preview:{x:b.x+6,y:model.endY,width:b.width-12,height:2}};
  // Include the small gaps and card padding by choosing the nearest visible row.
  const visible=model.regions.filter(row=>row.y+row.height>b.y && row.y<b.y+b.height);
  const distance=row=>Math.max(row.y-point.y,point.y-row.y-row.height,0);
  const row=visible.reduce((best,row)=>!best || distance(row)<distance(best)?row:best,null);
  if (!row || (row.machine??"")!==machine)return null;
  const after=!row.folder && point.y>=row.y+row.height/2;
  return {space:row.space,side:row.side,id:row.id,folder:row.folder,after,area:"sidebar",
    preview:{x:row.x,y:row.folder?row.y:row.y+(after?row.height:0),width:row.width,height:row.folder?row.height:2}};
}
