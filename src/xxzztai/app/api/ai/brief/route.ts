import { ApiError, handle, ok } from "@/lib/api-utils"
import { queryParam, requireQueryParam } from "@/app/api/_lib/http"
import { buildChapterBrief } from "@/lib/ai/brief"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const GET = handle(async (request) => {
  const novelId = requireQueryParam(request, "novelId", "作品")
  const chapterId = queryParam(request, "chapterId")
  const rawBudget = queryParam(request, "budget")
  const budget = rawBudget === undefined ? undefined : Number(rawBudget)
  if (budget !== undefined && (!Number.isFinite(budget) || budget < 0)) {
    throw new ApiError("上下文预算必须是非负数字", 400)
  }
  return ok(buildChapterBrief({ novelId, chapterId, budget }))
})
