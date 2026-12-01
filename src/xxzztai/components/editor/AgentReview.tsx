"use client";
import * as React from "react";
import { ArrowDown, ArrowUp, Check, FilePenLine, LocateFixed, RotateCcw, X } from "lucide-react";
import { Button, ConfirmDialog, useToast } from "@/components/ui/kit";
import { cn } from "@/lib/ui/cn";
import { splitBlocks } from "@/lib/diff/blocks";
import { chapterReviewSections, reviewUnits } from "@/lib/editor/agent-review";
import { reviewBar } from "@/lib/editor/review-bar";
import { saveUnwritten } from "@/lib/editor/unwritten-archive";
import { useEditorBridge } from "@/lib/editor/bridge";
import { apiGet, apiPatch, notifyDataChanged } from "@/lib/client/api";
import { AGENT_UPDATED, broadcastRun, commitAgent } from "@/lib/ai/agent/client";
import type { AgentRun } from "@/lib/ai/agent/types";
import { useT } from "@/lib/i18n";

/** 未改动正文的折叠：留首尾各一段，中间收起，作者仍能判断"这段放进小说里合不合适" */
function ContextFold({ blocks }: { blocks: { id: string; text: string }[] }) {
  const tr = useT();
  const [open, setOpen] = React.useState(false);
  if (open) {
    return <>{blocks.map(block => <p key={block.id} className="my-5 whitespace-pre-wrap">{block.text}</p>)}</>;
  }
  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      className="my-3 rounded px-1 font-sans text-[11px] text-ink-4 transition-colors duration-150 hover:text-ink"
    >
      {tr("… 略去 {n} 段未改动正文（展开）", { n: blocks.length })}
    </button>
  );
}

export function AgentReview({initial,changeId,onClose}:{initial:AgentRun;changeId:string;onClose:()=>void}) {
  const tr=useT();
  const {toast}=useToast();
  const [run,setRun]=React.useState(initial);
  const [choices,setChoices]=React.useState<Record<string,boolean>>({});
  const [busy,setBusy]=React.useState(false),[error,setError]=React.useState("");
  const [position,setPosition]=React.useState<{ key: string; index: number }>();
  const [confirm,setConfirm]=React.useState<null|"keepAll"|"revertAll"|"batch">(null);
  const animateJump = React.useRef(false);
  const busyRef=React.useRef(false);
  const bridge=useEditorBridge(),root=React.useRef<HTMLDivElement>(null);
  const toolbar = React.useRef<HTMLDivElement>(null);
  React.useEffect(()=>{
    let live=true;
    const receive=(value:AgentRun)=>{if(live && value.id===initial.id)setRun(current=>value.updatedAt>=current.updatedAt?value:current);};
    const onUpdate=(event:Event)=>receive((event as CustomEvent<AgentRun>).detail);
    window.addEventListener(AGENT_UPDATED,onUpdate);
    void apiGet<AgentRun>(`/api/ai/agent/${initial.id}?novelId=${encodeURIComponent(initial.novelId)}`).then(receive).catch(e=>{if(live)setError(e.message);});
    return()=>{live=false;window.removeEventListener(AGENT_UPDATED,onUpdate);};
  },[initial.id,initial.novelId]);
  const initialChange = run.changes.find(change => change.id === changeId);
  const initialPending = initialChange?.state === "pending";
  const scopes = React.useMemo(() => run.changes
    .filter(change => initialPending ? change.state === "pending" : change.state === "applied" || change.state === "reverted")
    .flatMap(change => chapterReviewSections(change).map(section => ({
      ...section, change, key: `${change.id}:${section.chapterId ?? ""}`, units: reviewUnits(section.before, section.after),
    }))).filter(section => section.units.length > 0), [run, initialPending]);
  const scope = scopes.find(section => section.key === position?.key)
    ?? scopes.find(section => section.change.id === changeId) ?? scopes[0];
  const change = scope?.change;
  const before = scope?.before ?? "";
  const units = scope?.units ?? [];
  const active = scope?.key === position?.key ? Math.min(position?.index ?? 0, Math.max(0, units.length - 1)) : 0;
  const pending = change?.state === "pending";
  const wholeBatch = Boolean(change?.chapterBatch);
  const scopeKey = scope?.key ?? "";
  const choiceKey = (id: string) => scopeKey + ":" + id;
  /** 做过决定 = 点过保留或还原 */
  const decided = units.filter(unit => choices[choiceKey(unit.id)] !== undefined).length;
  /** 保留 = 只点过"保留"的段；未决策一律不算 */
  const kept = units.filter(unit => choices[choiceKey(unit.id)] === true).length;
  const undecided = units.length - decided;
  /** 四态与主按钮的唯一含义都出自这里，见 lib/editor/review-bar.ts */
  const bar = reviewBar(units.length, kept, decided, wholeBatch);
  const total = scopes.reduce((count, section) => count + section.units.length, 0);
  const offset = (scope ? scopes.slice(0, scopes.indexOf(scope)) : []).reduce((count, section) => count + section.units.length, 0);
  const firstUnitId = units[0]?.id;
  const scrollToChange = React.useCallback((index: number, animate: boolean) => {
    const review = root.current;
    const section = review?.querySelector<HTMLElement>(`[data-change-index="${index}"]`);
    if (!section) return;
    const behavior = animate && !window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "auto";
    const viewport = review?.closest<HTMLElement>("[data-prose-scroll]");
    if (!viewport) {
      section.scrollIntoView({ behavior, block: "center" });
      return;
    }
    const headerOffset = (toolbar.current?.offsetHeight ?? 0) + 24;
    const top = viewport.scrollTop + section.getBoundingClientRect().top - viewport.getBoundingClientRect().top - headerOffset;
    viewport.scrollTo({ top, behavior });
  }, []);
  React.useLayoutEffect(() => {
    if ((!pending && !position) || !firstUnitId) return;
    const animate = animateJump.current;
    animateJump.current = false;
    const frame = window.requestAnimationFrame(() => scrollToChange(active, animate));
    return () => window.cancelAnimationFrame(frame);
  }, [pending, position, scopeKey, firstUnitId, active, scrollToChange]);
  const jump = (index: number) => {
    if (!total) return;
    let next = (index + total) % total;
    for (const section of scopes) {
      if (next < section.units.length) {
        animateJump.current = section.key === scopeKey;
        setPosition({ key: section.key, index: next });
        return;
      }
      next -= section.units.length;
    }
  };
  /**
   * 提交。三个动作互不重名：
   * - `kept`：只写作者点过「保留」的段，未决策段不写入（主按钮唯一含义）；
   * - `all` ：「全部保留」，一次写入整批（走分级确认）；
   * - `reject`：「全部还原」，整批结束、正文不动。
   */
  const finish=async(mode:"kept"|"all"|"reject")=>{
    if(!change||busyRef.current||!pending)return;
    busyRef.current=true;setBusy(true);setError("");
    const blocks=units.filter(unit=>mode==="all"||(mode==="kept"&&choices[choiceKey(unit.id)]===true)).flatMap(unit=>unit.ids);
    // 未决策段必须在提交前留档：服务端提交后 change.after 会被混合内容覆盖，原建议就没了
    const unwritten=units.filter(unit=>choices[choiceKey(unit.id)]===undefined);
    if(mode!=="all"&&unwritten.length){
      saveUnwritten({
        runId:run.id, changeId:change.id, chapterTitle:scope?.title??change.title, createdAt:Date.now(),
        units:unwritten.map(unit=>({index:units.indexOf(unit),beforeText:unit.beforeText??"",afterText:unit.afterText??""})),
      });
    }
    try {
      if (mode !== "reject" && (wholeBatch || blocks.length)) {
        const result=await commitAgent(run,{selections:[wholeBatch ? { id: change.id } : {id:change.id,blocks}]},bridge);
        const saved=result.changes.find(c=>c.id===change.id);
        const id=scope?.chapterId || saved?.appliedId || saved?.targetId;
        if(id)window.dispatchEvent(new CustomEvent("xxzztai:agent-navigate",{detail:{kind:"chapter",id}}));
      }else{
        const result=await apiPatch<AgentRun>(`/api/ai/agent/${run.id}`,{op:"reject",changeId:change.id,novelId:run.novelId,expectedUpdatedAt:run.updatedAt});
        broadcastRun(result);notifyDataChanged("agent");
        // 结束本批但正文没动：这句话必须说出来，否则作者会以为是自己取消了什么
        toast({title:tr("本批已结束，正文未改动")});
      }
      onClose();
    }catch(e){setError(e instanceof Error?e.message:tr("应用失败"));}
    finally{busyRef.current=false;setBusy(false);}
  };
  // 只记录选择，不自动提交：作者需要能先把每段都看一遍，再决定提交哪些。
  const choose=(id:string,keep:boolean)=>setChoices(current=>({...current,[choiceKey(id)]:keep}));
  const renderChange=(item:(typeof units)[number])=>{
    const index=units.indexOf(item),decision=choices[choiceKey(item.id)];
    if(pending && decision!==undefined)return <section key={item.id} data-change-index={index} className={cn("my-5 border-l-2 pl-4", decision?"border-jade/50":"border-danger/40")}>
      <button type="button" disabled={busy} className={cn("mb-1 font-sans text-[10px]", decision?"text-jade":"text-danger/80")} onClick={()=>setChoices(current=>{const next={...current};delete next[choiceKey(item.id)];return next;})}>{decision?tr("已保留 · 重新审阅"):tr("已还原 · 重新审阅")}</button>
      <p className={cn("whitespace-pre-wrap", decision?"":"text-ink-3")}>{decision?item.afterText:item.beforeText}</p>
    </section>;
    return <section key={item.id} data-change-index={index} className="my-7 border-t border-line/70 pt-3">
      <div className="mb-4 flex flex-wrap items-center gap-2 font-sans text-[11px]">
        <span className="mr-1 font-mono text-accent">{String(index+1).padStart(2,"0")}</span>
        <span className="text-ink-4">{item.beforeText?(item.afterText?tr("文字修订"):tr("删去段落")):tr("新增正文")}</span>
        {pending && !wholeBatch?<div className="ml-auto flex items-center gap-1">
          <button type="button" disabled={busy} className="inline-flex items-center gap-1 rounded-full bg-accent/10 px-3 py-1 text-accent transition-colors hover:bg-accent/20 disabled:opacity-40" onClick={()=>choose(item.id,true)}><Check className="size-3"/>{tr("保留")}</button>
          <button type="button" disabled={busy} className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-ink-3 transition-colors hover:bg-surface-2 disabled:opacity-40" onClick={()=>choose(item.id,false)}><RotateCcw className="size-3"/>{tr("还原")}</button>
        </div>:!pending?<span className="ml-auto text-ink-4">{tr("历史快照")}</span>:null}
      </div>
      {item.beforeText?<div className="mb-5 border-l border-line-strong pl-4">
        <span className="mb-1 block font-sans text-[10px] tracking-widest text-ink-4">{tr("原文")}</span>
        <p className="whitespace-pre-wrap text-ink-3">{item.inline?item.inline.filter(s=>s.type!=="add").map((s,i)=><span key={i} className={s.type==="del"?"rounded-[3px] bg-danger/10 px-0.5 text-danger line-through decoration-danger/60 decoration-[1.5px]":""}>{s.text}</span>):<del className="rounded-[3px] bg-danger/10 px-0.5 text-danger decoration-danger/60">{item.beforeText}</del>}</p>
      </div>:null}
      {item.afterText?<div className="border-l-2 border-accent/30 pl-4">
        <span className="mb-1 block font-sans text-[10px] tracking-widest text-accent/80">{item.beforeText?tr("修订稿"):tr("新稿")}</span>
        <p className="whitespace-pre-wrap">{item.inline?item.inline.filter(s=>s.type!=="del").map((s,i)=><span key={i} className={s.type==="add"?"rounded-[3px] bg-jade-soft px-0.5 text-jade underline decoration-jade/40 underline-offset-4":""}>{s.text}</span>):<span className="rounded-[3px] bg-jade-soft px-0.5 text-jade">{item.afterText}</span>}</p>
      </div>:null}
    </section>;
  };
  const blocks=splitBlocks(before),byId=new Map(units.filter(c=>c.type!=="added").map(c=>[c.id,c]));
  const additions=(anchor:string|null)=>units.filter(c=>c.type==="added"&&c.anchorId===anchor).map(renderChange);
  /** 正文按"改动块 + 未改动段落"混排；未改动段落连成一段时只留首尾，中间可展开 */
  const body:React.ReactNode[]=[];
  let unchanged:typeof blocks=[];
  const flushUnchanged=()=>{
    if(!unchanged.length)return;
    const run=unchanged;unchanged=[];
    const render=(block:typeof run[number])=><React.Fragment key={block.id}><p className="my-5 whitespace-pre-wrap">{block.text}</p>{additions(block.id)}</React.Fragment>;
    if(run.length<=3){run.forEach(block=>body.push(render(block)));return;}
    body.push(render(run[0]));
    body.push(<ContextFold key={`fold-${run[0].id}`} blocks={run.slice(1,-1)}/>);
    body.push(render(run[run.length-1]));
  };
  for(const block of blocks){
    const item=byId.get(block.id);
    if(item){flushUnchanged();body.push(<React.Fragment key={block.id}>{renderChange(item)}{additions(block.id)}</React.Fragment>);}
    else unchanged.push(block);
  }
  flushUnchanged();
  /** 底条陈述行：四态常驻，不出现空行（空行在半透明条上像渲染失败） */
  const statement = !pending ? tr("本轮修改的历史快照，关闭即可返回当前正文。")
    : bar.statement==="batch" ? tr("此候选会整体应用，包含正文和其他章节改动。")
    : bar.statement==="idle" ? tr("还有 {n} 段没看；先保留至少一段，才能写入。",{n:units.length})
    : bar.statement==="reverted" ? tr("没有要写入的段落；要结束本批请点「全部还原」。")
    : bar.statement==="complete" ? tr("全部已看完")
    : tr("还有 {n} 段没看，确认后这 {n} 段不会改动正文。",{n:undecided});
  /** 中档按钮：两个「全部」恒定同档，不随状态换档（换档会被读成"界面变了"） */
  const midClass="h-7 px-2 text-[11px] border-line-strong bg-surface-2 text-ink shadow-none hover:bg-surface-3";
  const midOff="h-7 px-2 text-[11px] border-line bg-surface-2 text-ink-3 shadow-none cursor-not-allowed hover:bg-surface-2";
  return <div ref={root} data-testid="agent-inline-review" className="ai-surface pb-8">
    <div ref={toolbar} className="sticky top-2 z-20 mb-7 overflow-hidden rounded-xl border border-line/80 bg-surface/95 shadow-sm backdrop-blur">
      <div className="flex items-start gap-3 px-4 pt-4">
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent"><FilePenLine className="size-4"/></span>
        <div className="min-w-0 flex-1 font-sans">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1"><span className="text-[13px] font-medium text-ink">{pending?tr("审阅修订"):tr("修订存档")}</span><span className="text-[10px] tabular-nums text-ink-4">{pending?tr("已保留 {kept} / {total} 段",{kept,total:units.length}):tr("{n} 处改动",{n:units.length,count:units.length})}</span></div>
          <p className="mt-1 truncate text-[11px] text-ink-3">{scope?.title}</p>
        </div>
        <button type="button" className="flex size-7 shrink-0 items-center justify-center rounded-full text-ink-4 transition-colors hover:bg-surface-2 hover:text-ink" aria-label={tr("返回正文编辑")} disabled={busy} onClick={onClose}><X className="size-3.5"/></button>
      </div>
      <div className="flex flex-wrap items-center gap-1 px-3 pb-3 pt-3">
        {total>1?<div className="mr-auto flex items-center gap-1"><Button size="sm" variant="ghost" className="h-7 px-2 text-[11px]" icon={<ArrowUp className="size-3"/>} onClick={()=>jump(offset+active-1)}>{tr("上一处")}</Button><span className="px-1 font-mono text-[10px] tabular-nums text-ink-4">{offset+active+1}/{total}</span><Button size="sm" variant="ghost" className="h-7 px-2 text-[11px]" icon={<ArrowDown className="size-3"/>} onClick={()=>jump(offset+active+1)}>{tr("下一处")}</Button></div>:null}
        {total===1?<Button size="sm" variant="ghost" className="mr-auto h-7 px-2 text-[11px]" icon={<LocateFixed className="size-3"/>} onClick={()=>jump(0)}>{tr("定位改动")}</Button>:null}
        {pending?<div className="ml-auto flex items-center gap-1">
          {bar.keepAll!=="hidden"?<Button size="sm" variant="secondary" className={bar.keepAll==="disabled"?midOff:midClass} aria-disabled={bar.keepAll==="disabled"||undefined} aria-describedby={bar.keepAll==="disabled"?"xz-kept-all-reason":undefined} onClick={()=>{if(bar.keepAll==="disabled"||busy)return;if(kept<units.length)setConfirm("keepAll");else void finish("all");}}>{tr("全部保留")}</Button>:null}
          {(bar.revertAll==="enabled"||bar.revertAll==="disabled")?<Button size="sm" variant="secondary" className={bar.revertAll==="disabled"?midOff:midClass} aria-disabled={bar.revertAll==="disabled"||undefined} onClick={()=>{if(bar.revertAll==="disabled"||busy)return;if(kept>0)setConfirm("revertAll");else void finish("reject");}}>{tr("全部还原")}</Button>:null}
          {bar.confirm?<Button size="sm" variant="primary" className="h-7 px-3 text-[11px]" loading={busy} disabled={!units.length} icon={<Check className="size-3"/>} onClick={()=>{if(wholeBatch)setConfirm("batch");else void finish("kept");}}>{tr("确认审阅结果")}</Button>:null}
          {/* S3：全部还原是唯一前进动作，升 primary 并钉在最右 */}
          {bar.revertAll==="primary"?<Button size="sm" variant="primary" className="h-7 px-3 text-[11px]" loading={busy} icon={<RotateCcw className="size-3"/>} onClick={()=>void finish("reject")}>{tr("全部还原")}</Button>:null}
        </div>:null}
      </div>
      <div className="border-t border-line/60 bg-paper/40 px-4 py-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] leading-relaxed text-ink-4">
          {pending?<span className="font-medium tabular-nums text-ink-3">{undecided>0?tr("写入 {kept} 段 · {n} 段不写入",{kept,n:undecided}):tr("写入 {kept} 段",{kept})}</span>:null}
          {pending?<><span className="inline-flex items-center gap-1"><span aria-hidden className="size-2 rounded-[2px] bg-jade-soft ring-1 ring-jade/40"/><span className="text-jade">{tr("新增")}</span></span><span className="inline-flex items-center gap-1"><span aria-hidden className="size-2 rounded-[2px] bg-danger/15 ring-1 ring-danger/40"/><span className="text-danger/80">{tr("删除（划线）")}</span></span></>:null}
          <span>{statement}</span>
          {/* 灰按钮的读屏通道：aria-disabled 只救了键盘，理由必须另挂 description */}
          <span id="xz-kept-all-reason" className="sr-only">{tr("已经全部保留了，无需再操作")}</span>
        </div>
        {error?<p role="alert" className="mt-2 text-[11px] text-danger">{error}</p>:null}
      </div>
    </div>
    <div className="font-serif text-[17px] leading-[2.1] text-ink-2">{additions(null)}{body}{!units.length?<p>{tr("内容没有变化。")}</p>:null}</div>
    <ConfirmDialog
      open={confirm==="keepAll"}
      title={tr("保留全部 {total} 段改动？",{total:units.length})}
      description={undecided>0
        ? tr("其中 {n} 段你还没有看过。确认后这些改动会直接写入正文。",{n:undecided})
        : tr("确认后这些改动会直接写入正文。")}
      confirmText={tr("写入 {total} 段",{total:units.length})}
      cancelText={tr("回去继续看")}
      loading={busy}
      onClose={()=>setConfirm(null)}
      onConfirm={()=>{setConfirm(null);void finish("all");}}
    />
    <ConfirmDialog
      open={confirm==="revertAll"}
      title={wholeBatch?tr("放弃这批改动？"):tr("放弃已保留的 {n} 段？",{n:kept})}
      description={tr("这批改动会整批结束，正文不会改变。")}
      confirmText={tr("放弃并结束")}
      cancelText={tr("继续审阅")}
      loading={busy}
      onClose={()=>setConfirm(null)}
      onConfirm={()=>{setConfirm(null);void finish("reject");}}
    />
    <ConfirmDialog
      open={confirm==="batch"}
      title={tr("应用这批改动？")}
      description={tr("这批改动会整体应用，包含正文与其他章节的改动。")}
      confirmText={tr("应用此项")}
      cancelText={tr("继续审阅")}
      loading={busy}
      onClose={()=>setConfirm(null)}
      onConfirm={()=>{setConfirm(null);void finish("all");}}
    />
  </div>;
}
