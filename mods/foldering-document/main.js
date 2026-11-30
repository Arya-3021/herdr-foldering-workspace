// A full-height document reader beside the terminals, scoped to its workspace.
import {View,div} from "gpui-kit";
import {h_flex,v_flex,TextView,Editor,EditorState} from "gpui-base";
import {props,checking,readTextFile,watchFolder,shared,setShared,theme,settings} from "herdr";
const DOCUMENTS="workspace.files.documents.v1", PANELS="workspace.files.panels.v1";
const signature=p=>JSON.stringify([p.file,p.on,p.space,p.mode]);
export default class Document extends View {
  init(_p,cx) {this.text=null;this.code=null;if(!checking())this.load(cx);}
  load(cx) {
    const p=props()??{},key=signature(p);
    if(key!==this.context) {this.pendingWatch?.cancel();this.pendingWatch=null;this.watching=null;this.text=null;this.code?.release();this.code=null;}
    this.context=key;this.error=null;
    if(!p.file)return;
    cx.spawn(async cx=>{
      try {
        let text=await readTextFile(p.file,{on:p.on});
        if(this.context!==key)return;
        if(text===null)throw new Error("파일이 이동되었거나 삭제되었습니다.");
        if(text.includes("\0"))throw new Error("텍스트 문서로 읽을 수 없는 파일입니다.");
        if(text.length>400000)text=text.slice(0,400000)+"\n\n… (문서가 길어 일부만 표시합니다)";
        if(this.text!==text) {
          this.text=text;
          this.code?.release();this.code=null;
          if(p.mode==="source")this.code=EditorState.new({language:"md",readonly:true,value:text,font_size:12,font_family:settings().font_family});
        }
        this.watch(p,key,cx);
      } catch(error) {if(this.context===key)this.error=String(error);}
      finally {cx.notify();}
    });
  }
  watch(p,key,cx) {
    if(p.on || this.watching===key)return;
    this.watching=key;
    const folder=p.file.slice(0,p.file.lastIndexOf("/"))||"/";
    cx.spawn(async cx=>{
      try {while(this.context===key) {
        const pending=watchFolder(folder);this.pendingWatch=pending;
        const changed=await pending;
        if(this.pendingWatch===pending)this.pendingWatch=null;
        if(this.context!==key)return;
        if(changed.some(path=>path===folder || path===p.file)){await cx.sleep(150);this.load(cx);}
      }} catch {if(this.context===key)this.watching=null;}
    });
  }
  closeDocument(files=false) {
    const p=props(),next={...(shared(DOCUMENTS)??{})};delete next[p.space];setShared(DOCUMENTS,next);
    if(files)setShared(PANELS,{...(shared(PANELS)??{}),[p.space]:true});
  }
  render(cx) {
    const p=props()??{},t=theme();
    if(!checking() && this.context!==signature(p))this.load(cx);
    const name=(p.file??"").split(/[\\/]/).pop()||"문서";
    const button=(id,label,hint,action)=>div().id(id).px(7).py(4).rounded(4).cursor_default().text_size(11).text_color("#536174").tooltip(hint).hover(e=>e.bg("#d7dde3")).on_click(action).child(label);
    return v_flex().id("foldering-document").size_full().min_w(0).min_h(0).overflow_hidden().bg("#ffffff").text_color("#252a31").text_size(13)
      .child(h_flex().h(38).flex_none().px(12).gap(6).items_center().bg("#e5e8eb").border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_size(12).tooltip(p.file??"").child(name))
        .child(button("document-files","파일 목록","옆에 파일 목록 열기·닫기",()=>setShared(PANELS,{...(shared(PANELS)??{}),[p.space]:!shared(PANELS)?.[p.space]})))
        .child(button("document-mode",p.mode==="source"?"문서":"원문","문서 / 원문 전환",()=>setShared(DOCUMENTS,{...(shared(DOCUMENTS)??{}),[p.space]:{...(shared(DOCUMENTS)?.[p.space]??{}),mode:p.mode==="source"?"markdown":"source"}})))
        .child(button("document-refresh","↻","다시 읽기",(_e,cx)=>this.load(cx)))
        .child(button("document-close","×","문서 닫기",()=>this.closeDocument())))
      .child(this.error?div().p(20).text_color(t.blocked).child(this.error):this.text===null?div().p(20).text_color(t.muted).child("문서 읽는 중…"):
        p.mode==="source" && this.code?Editor.new(this.code).flex_1().min_w(0).min_h(0):
        TextView.markdown(`document-${p.file}`,this.text).selectable(true).scrollable(true).p(24).flex_1().min_w(0).min_h(0));
  }
  close(){this.pendingWatch?.cancel();this.code?.release();}
}
