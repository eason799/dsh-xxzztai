import { Bookmark, MapPin, MapPinned, Sprout, UserRound } from "lucide-react";
import { AXIOM_KIND_LABEL, AXIOM_PRECISION_LABEL, CHARACTER_ROLE_LABEL, LOCATION_KIND_LABEL, WORLD_CATEGORY_LABEL, WORLD_IMPORTANCE_LABEL, FORESHADOW_STATUS_LABEL } from "@/lib/types";
import { stripHtml } from "@/lib/ui/cn";
import type { Fields } from "@/lib/ai/agent/types";
import { useT } from "@/lib/i18n";

/** Shared preview for saved materials and agent candidates. */
export function MaterialPreview({kind,fields,showTitle=true}:{kind:"character"|"world"|"location"|"foreshadow"|"axiom";fields:Fields;showTitle?:boolean}) {
  const tr=useT();
  const text=(key:string)=>typeof fields[key]==="string"?stripHtml(String(fields[key])):"";
  const Icon=kind==="character"?UserRound:kind==="location"?MapPinned:kind==="world"?MapPin:kind==="axiom"?Sprout:Bookmark;
  const title=text("name")||text("title");
  const description=kind==="character"?text("identity"):kind==="location"?text("summary")||text("sensory"):kind==="world"?text("summary")||text("content"):kind==="axiom"?text("content"):text("description");
  const categoryLabel=kind==="character"?CHARACTER_ROLE_LABEL[text("role") as keyof typeof CHARACTER_ROLE_LABEL]:kind==="location"?LOCATION_KIND_LABEL[text("kind") as keyof typeof LOCATION_KIND_LABEL]:kind==="world"?WORLD_CATEGORY_LABEL[text("category") as keyof typeof WORLD_CATEGORY_LABEL]:kind==="axiom"?AXIOM_KIND_LABEL[text("kind") as keyof typeof AXIOM_KIND_LABEL]:FORESHADOW_STATUS_LABEL[text("status") as keyof typeof FORESHADOW_STATUS_LABEL];
  const importanceLabel=kind==="world"||kind==="location"?WORLD_IMPORTANCE_LABEL[text("importance") as keyof typeof WORLD_IMPORTANCE_LABEL]:undefined;
  const category=categoryLabel?tr(categoryLabel):undefined;
  const importance=importanceLabel?tr(importanceLabel):undefined;
  const precisionLabel=kind==="axiom"?AXIOM_PRECISION_LABEL[text("precision") as keyof typeof AXIOM_PRECISION_LABEL]:undefined;
  const badges=[category,
    importance?tr("重要·{level}",{level:importance}):"",
    precisionLabel?tr("公理精度·{level}",{level:tr(precisionLabel)}):"",
    ...(kind==="character"?[text("gender"),text("age")]:[])];
  const tags=(Array.isArray(fields.tags)?fields.tags.filter((t):t is string=>typeof t==="string"):[]).slice(0,3);
  const facts=kind==="character"?[["性格",text("personality")],["目标",text("goals")],["近况",text("currentState")],["口吻",text("speechStyle")]].filter(([,value])=>value).slice(0,2):[];
  return <span className="flex min-w-0 items-start gap-3" data-testid="material-preview">
    <span className={`mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl border ${kind==="character"?"border-[#9a83a0]/15 bg-[#9a83a0]/10 text-[#88718f] dark:text-[#baa7c1]":kind==="location"?"border-accent/20 bg-accent/10 text-accent":kind==="world"?"border-jade/15 bg-jade/10 text-jade":kind==="axiom"?"border-emerald-400/20 bg-emerald-400/10 text-emerald-700 dark:text-emerald-300":"border-gold/20 bg-gold/10 text-gold"}`}><Icon className="size-4" strokeWidth={1.5}/></span>
    <span className="block min-w-0 flex-1">
      {showTitle?<span className="mb-1 block truncate font-serif text-[14px] font-semibold leading-6 text-ink">{title}</span>:null}
      {description?<span className="line-clamp-2 text-[12px] leading-[1.8] text-ink-2">{description}</span>:<span className="text-[11px] text-ink-4">{tr("尚未填写资料")}</span>}
      {[...badges,...tags].filter(Boolean).length?<span className="mt-2 flex flex-wrap gap-1">{[...badges,...tags].filter(Boolean).slice(0,4).map((b,i)=><span key={i} className="max-w-full truncate rounded-md bg-surface-2 px-1.5 py-0.5 text-[10px] leading-4 text-ink-3">{b}</span>)}</span>:null}
      {facts.length?<span className="mt-2 block space-y-1 text-[11px] leading-[1.7] text-ink-3">{facts.map(([label,value])=><span key={label} className="line-clamp-2"><span className="mr-1.5 text-ink-4">{tr(label)}</span>{value}</span>)}</span>:null}
    </span>
  </span>;
}
