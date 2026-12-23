/**
 * Fails when someone's private student data is about to enter the repository.
 *
 * Usage:
 *   node tools/check-private-data.mjs               the files staged for commit
 *   node tools/check-private-data.mjs <base> <head> every file version added since <base>
 *
 * The second form also catches a file that one commit adds and a later commit
 * deletes: it would still be public in the history. Values the old version of a
 * file already had are not reported again. Matched values are never printed,
 * because CI logs are public too.
 */
import { execFileSync } from "node:child_process";

const BLOCKED_PATHS = [
  [/(^|\/)(vtop-snapshots|tmp-vtop-inspect)\//, "saved VTOP pages"],
  [/(^|\/)parity\.test\.ts\.snap$/, "parser output made from real VTOP pages"],
  [/(^|\/)commonTest\/resources\/fixtures\//, "test data made from a real account"],
  [/(^|\/)login-session\.json$/, "a saved login session"],
];

const SELF = /(^|\/)check-private-data\.mjs$/;
const SKIPPED = /(^|\/)(pnpm-lock\.yaml|package-lock\.json|skills-lock\.json|verification-metadata\.xml)$/;

/** Sample values: repeated digits, or a straight run such as 9876543210. */
function looksFake(digits) {
  const body = digits.slice(1);
  return (
    new Set(body).size <= 2 ||
    "01234567890123456789".includes(body) ||
    "98765432109876543210".includes(body)
  );
}

// Between a label and its value: quotes, colons, HTML tags, but no other digits.
const GAP = String.raw`[^0-9]{0,60}?`;

const RULES = [
  ["bank account number", new RegExp(String.raw`account[ _]?(?:number|no)\b${GAP}(\d{9,18})(?!\d)`, "gi")],
  ["bank IFSC code", /\b[A-Z]{4}0(\d{6})\b/g],
  ["application number", new RegExp(String.raw`application[ _]?(?:number|no)\b${GAP}(\d{10})(?!\d)`, "gi")],
  ["phone number", new RegExp(String.raw`(?:mobile|phone)[ _]?(?:number|no)?\b${GAP}([6-9]\d{9})(?!\d)`, "gi")],
];

const REGISTER_NUMBER = /["'`]\d{2}[A-Z]{3}\d{4}["'`]/;
const PASSWORD = /\bpass(?:word|wd)?["']?\s*[:=,]\s*["'`]([^"'`\s${}<>]{8,})["'`]/gi;
const SAMPLE_PASSWORD = /pass|secret|test|demo|fake|example|dummy|wrong|sample/i;

function findings(path, text, oldText) {
  const found = [];
  const report = (match, value, name) => {
    if (oldText.includes(value)) return;
    found.push(`${path}:${text.slice(0, match.index).split("\n").length}  ${name}`);
  };
  for (const [name, pattern] of RULES) {
    for (const match of text.matchAll(pattern)) {
      if (!looksFake(match[1])) report(match, match[1], name);
    }
  }
  for (const match of text.matchAll(PASSWORD)) {
    const nearby = text.slice(Math.max(0, match.index - 300), match.index + 300);
    if (REGISTER_NUMBER.test(nearby) && !SAMPLE_PASSWORD.test(match[1])) {
      report(match, match[1], "password next to a register number");
    }
  }
  return found;
}

const git = (...args) => execFileSync("git", args, { maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "pipe"] });

/** A file's text, or "" when it is binary or does not exist there. */
function textOf(object) {
  try {
    const content = git("cat-file", "blob", object);
    return content.subarray(0, 8000).includes(0) ? "" : content.toString("utf8");
  } catch {
    return "";
  }
}

/** [path, object] for each file version to check. */
function filesToCheck(base, head) {
  if (!base) {
    const staged = git("diff", "--cached", "--name-only", "--diff-filter=d", "-z").toString();
    return staged.split("\0").filter(Boolean).map((path) => [path, `:${path}`]);
  }
  // Commits and folders are listed too: only blobs are files.
  const listed = git("rev-list", "--objects", "--filter=object:type=blob", "--filter-provided-objects", `${base}..${head}`);
  return listed.toString().split("\n").filter((line) => line.includes(" ")).map((line) => {
    const space = line.indexOf(" ");
    return [line.slice(space + 1), line.slice(0, space)];
  });
}

const [base, head = "HEAD"] = process.argv.slice(2);
const files = filesToCheck(base, head);
const problems = new Set();

for (const [path, object] of files) {
  const blocked = BLOCKED_PATHS.find(([pattern]) => pattern.test(path));
  if (blocked) {
    problems.add(`${path}  ${blocked[1]}`);
  } else if (!SELF.test(path) && !SKIPPED.test(path)) {
    const oldText = textOf(`${base ?? "HEAD"}:${path}`);
    for (const problem of findings(path, textOf(object), oldText)) problems.add(problem);
  }
}

if (problems.size > 0) {
  console.error("Private data check failed. Values are hidden on purpose:\n");
  for (const problem of problems) console.error(`  ${problem}`);
  console.error(
    "\nUse made-up values such as 9999999999. If this is real data, deleting it in a new" +
      "\ncommit is not enough: remove it from the branch's history, then push again.",
  );
  process.exit(1);
}
console.log(`Private data check passed (${files.length} new file versions).`);
