// Keep native divider sizes when groups are split, moved, zoomed or closed.
export function buildGroups(state, sessions, previous) {
  const old = new Map();
  function index(node,parent = null) {if (!node) return; old.set(node.id,{node,parent}); for (const child of node.children ?? []) index(child,node.id);}
  index(previous);
  function allocation(id,parent,origin) {
    let record = old.get(id) ?? old.get(`foldering-${origin}`);
    while (record && record.parent !== parent) record = old.get(record.parent);
    return record?.node.size ? {...record.node.size} : {weight:1};
  }
  function build(tree,parent) {
    if (tree.group) {
      const group = tree.group, id = `foldering-${group}`, p = sessions.find(p => p.pane === state.selected[group]);
      return {id,type:"column",size:allocation(id,parent),resizable:false,
        border:{width:0,color:"#c6cdd5"},focus:{border:{width:0,color:"#6d9de5"}},
        ...(state.zoom && state.zoom !== group ? {hidden:true} : {}),children:[
        {id:`foldering-header-${group}`,type:"block",size:{px:38},content:{mod:"foldering-workspace",props:{role:"tabs",side:group}}},
        {id:`foldering-body-${group}`,type:"block",content:p ? {terminal:p.terminal} : {mod:"foldering-workspace",props:{role:"empty",side:group}}}
      ]};
    }
    const children = tree.children.map(child => build(child,tree.id));
    if (typeof tree.ratio === "number") children.forEach((child,i)=>{
      if (old.get(child.id)?.parent !== tree.id) child.size = {weight:i===0 ? tree.ratio : 1-tree.ratio};
    });
    return {id:tree.id,type:tree.direction === "down" ? "column" : "row",size:allocation(tree.id,parent,tree.origin),divider:{width:1,color:"#b9c2cc"},...(children.every(c=>c.hidden) ? {hidden:true} : {}),children};
  }
  const root = {...previous,id:"foldering-columns",type:"row",children:[build(state.tree,"foldering-columns")]};
  delete root.hidden;
  delete root.resizable;
  return root;
}

// Two splitters, each with only two neighbours: terminals / previews, then
// files / document. Three siblings redistributed every flexible panel on drag.
export function arrangePreview(tree, previous, saved = {}, reset = false) {
  const find=(node,id)=>node?.id===id?node:(node?.children??[]).map(c=>find(c,id)).find(Boolean);
  const content=find(tree,"foldering-content"),columns=find(tree,"foldering-columns");
  const files=find(tree,"foldering-files"),document=find(tree,"foldering-document");
  if(!content || !columns || !files || !document)return saved;
  const mode=(files,doc)=>!files?.hidden&&!doc?.hidden?"both":!files?.hidden?"files":!doc?.hidden?"document":"none";
  const oldPreview=find(previous,"foldering-preview"),oldMode=mode(find(previous,"foldering-files"),find(previous,"foldering-document"));
  const nextMode=mode(files,document),cache=reset?{}:{...saved};
  if(oldPreview && !reset)cache[oldMode]={columns:find(previous,"foldering-columns")?.size??{weight:1},
    preview:oldPreview.size??{weight:1.2},files:find(previous,"foldering-files")?.size??{px:220}};
  let preview=find(tree,"foldering-preview");
  if(!preview)preview={id:"foldering-preview",type:"row",divider:{width:1,color:"border"},children:[]};
  content.children=content.children.filter(c=>!["foldering-files","foldering-document","foldering-preview"].includes(c.id));
  content.children.push(preview);
  preview.children=[files,document];preview.hidden=nextMode==="none";
  const defaults=nextMode==="files"?{columns:{weight:1},preview:{px:220},files:{weight:1}}:
    {columns:{weight:1},preview:{weight:1.2},files:{px:220}};
  if(reset || !oldPreview || nextMode!==oldMode) {
    const sizes=cache[nextMode]??defaults;
    columns.size={...sizes.columns};preview.size={...sizes.preview};files.size={...sizes.files};
  }
  columns.min=400;document.min=320;document.max=1000;document.size={weight:1};
  files.min=180;files.max=340;
  // Reserve the tree's full drag range, so an outer drag never clips the reader.
  preview.min=nextMode==="both"?files.max+document.min+1:nextMode==="files"?180:320;
  preview.max=nextMode==="files"?340:1000;
  if(nextMode==="files")files.size={weight:1};
  else files.size={px:Math.max(180,Math.min(340,files.size?.px??220))};
  if(nextMode==="none")columns.size={weight:1};
  return cache;
}
