import { handle, ok } from "@/lib/api-utils"
import { queryParam, requireQueryParam } from "@/app/api/_lib/http"
import { getArtifact, getRevision, getRevisionStatus, listRevisions } from "@/lib/db/memory-revisions"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** Read-only audit surface: status + list, one revision, or one verifiable artifact. */
export const GET = handle(async (request) => {
  const novelId = requireQueryParam(request, "novelId", "作品")
  const artifactId = queryParam(request, "artifactId")
  if (artifactId) {
    return ok(getArtifact(novelId, artifactId, queryParam(request, "verify") === "true"))
  }
  const revisionId = queryParam(request, "revisionId")
  if (revisionId) return ok(getRevision(novelId, revisionId))
  return ok({ status: getRevisionStatus(novelId), revisions: listRevisions(novelId) })
})
