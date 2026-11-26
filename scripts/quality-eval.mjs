import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { buildBudgetBrief } from "./lib/brief-budget.mjs"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const fixturePath = path.join(root, "test-support", "quality", "brief.annotation.json")
const fixture = JSON.parse(readFileSync(fixturePath, "utf8"))

let passed = 0
let total = 0
for (const testCase of fixture.cases) {
  const result = buildBudgetBrief(testCase.sections, testCase.budget)
  const included = new Set(result.included)
  const dropped = new Set(result.dropped)
  for (const id of testCase.expectIncluded ?? []) {
    total += 1
    if (included.has(id)) passed += 1
    else console.error(`${testCase.name}: expected ${id} to be included`)
  }
  for (const id of testCase.expectDropped ?? []) {
    total += 1
    if (dropped.has(id)) passed += 1
    else console.error(`${testCase.name}: expected ${id} to be dropped`)
  }
  if (testCase.expectOverBudget !== undefined) {
    total += 1
    if (result.overBudget === testCase.expectOverBudget) passed += 1
    else console.error(`${testCase.name}: wrong overBudget flag`)
  }
  if (testCase.expectMarkdownContains) {
    total += 1
    if (result.markdown.includes(testCase.expectMarkdownContains)) passed += 1
    else console.error(`${testCase.name}: markdown is missing ${testCase.expectMarkdownContains}`)
  }
}

const accuracy = total ? passed / total : 1
console.log(JSON.stringify({ cases: fixture.cases.length, checks: total, passed, accuracy }, null, 2))
if (accuracy < 0.8) process.exit(1)
