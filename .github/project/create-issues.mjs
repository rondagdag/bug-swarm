#!/usr/bin/env node
/**
 * Creates the labels, milestones and issues in .github/project/issues.json
 * on a GitHub repo, using the GitHub CLI (`gh auth login` first).
 *
 *   node .github/project/create-issues.mjs <owner/repo>          # create
 *   node .github/project/create-issues.mjs <owner/repo> --dry    # print only
 *
 * Safe to re-run: existing labels, milestones and issues (same title) are skipped.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const [repo, flag] = process.argv.slice(2);
const dry = flag === "--dry";
if (!repo || !repo.includes("/")) {
  console.error("Usage: node .github/project/create-issues.mjs <owner/repo> [--dry]");
  process.exit(1);
}
const plan = JSON.parse(readFileSync(new URL("./issues.json", import.meta.url), "utf8"));

const gh = (args, input) =>
  JSON.parse(execFileSync("gh", ["api", ...args], { input, encoding: "utf8" }) || "null");
const ghPaged = (path) =>
  JSON.parse(execFileSync("gh", ["api", "--paginate", "--slurp", path], { encoding: "utf8" })).flat();

const existingLabels = dry ? [] : ghPaged(`repos/${repo}/labels?per_page=100`).map((l) => l.name);
for (const l of plan.labels) {
  if (existingLabels.includes(l.name)) continue;
  console.log(`label     ${l.name}`);
  if (!dry) gh([`repos/${repo}/labels`, "--method", "POST", "--input", "-"], JSON.stringify(l));
}

const existingMs = dry ? [] : ghPaged(`repos/${repo}/milestones?state=all&per_page=100`);
const msNumber = [];
for (const m of plan.milestones) {
  let found = existingMs.find((x) => x.title === m.title);
  if (!found) {
    console.log(`milestone ${m.title} (due ${m.due_on})`);
    if (!dry)
      found = gh([`repos/${repo}/milestones`, "--method", "POST", "--input", "-"],
        JSON.stringify({ title: m.title, description: m.description, due_on: `${m.due_on}T23:59:59Z` }));
  }
  msNumber.push(found?.number);
}

const existingIssues = dry ? [] : ghPaged(`repos/${repo}/issues?state=all&per_page=100`).map((i) => i.title);
let created = 0;
for (const i of plan.issues) {
  if (existingIssues.includes(i.t)) continue;
  const body = `${i.b}\n\nSpec: docs/SPEC.md · Plan: docs/IMPLEMENTATION_PLAN.md (${plan.milestones[i.m].title})`;
  console.log(`issue     [${plan.milestones[i.m].title}] ${i.t}`);
  if (!dry) {
    gh([`repos/${repo}/issues`, "--method", "POST", "--input", "-"],
      JSON.stringify({ title: i.t, body, labels: i.l, milestone: msNumber[i.m] }));
    created++;
  }
}
console.log(dry ? "\nDry run: nothing created." : `\nDone: ${created} new issues.`);
