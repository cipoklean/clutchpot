import crypto from "node:crypto";
import vm from "node:vm";
import { isDeepStrictEqual } from "node:util";

export const CODE_SPRINT_DEFAULTS = {
  durationSec: 90,
  pledgeWindowSec: 180,
  pledgeOptionsCkb: [1, 5, 10, 25],
  verifierLabel: "Server-Side Sandboxed VM Verifier (500ms)",
};

export interface CodeTestCase {
  args: unknown[];
  expected: unknown;
  hidden: boolean;
  label: string;
}

export interface CodeSprintPuzzle {
  id: string;
  title: string;
  prompt: string;
  functionName: "solve";
  starterCode: string;
  cases: CodeTestCase[];
}

export interface PublicCodeSprintPuzzle {
  id: string;
  title: string;
  prompt: string;
  functionName: "solve";
  starterCode: string;
  totalTests: number;
  sampleCases: Array<{
    label: string;
    args: unknown[];
    expected: unknown;
  }>;
}

export interface CodeEvaluationResult {
  passed: boolean;
  passedCount: number;
  totalCount: number;
  runtimeMs: number;
  error: string | null;
  caseResults: Array<{
    label: string;
    hidden: boolean;
    passed: boolean;
    error?: string;
    actual?: unknown;
    expected?: unknown;
  }>;
}

export const CODE_SPRINT_PUZZLES: CodeSprintPuzzle[] = [
  {
    id: "balanced-brackets",
    title: "Balanced Brackets Validator",
    prompt:
      "Implement `solve(s)` returning `true` if all `()`, `[]`, and `{}` brackets in string `s` are properly balanced and nested (ignore non-bracket characters), otherwise `false`.",
    functionName: "solve",
    starterCode: `function solve(s) {\n  // Return true if (), [], {} are validly nested in s\n  return false;\n}\n`,
    cases: [
      { label: "Simple nested", args: ["({[]})"], expected: true, hidden: false },
      { label: "Mismatched pair", args: ["([)]"], expected: false, hidden: false },
      { label: "Text with brackets", args: ["fiber(channel[0]) { ok }"], expected: true, hidden: false },
      { label: "Empty string", args: [""], expected: true, hidden: true },
      { label: "Unclosed opener", args: ["(((()))"], expected: false, hidden: true },
      { label: "Closing first", args: ["}{()"], expected: false, hidden: true },
    ],
  },
  {
    id: "two-sum-indices",
    title: "Two-Sum Sorted Indices",
    prompt:
      "Implement `solve(nums, target)` returning a 2-element array `[i, j]` with `i < j` such that `nums[i] + nums[j] === target`, or `null` if no pair exists.",
    functionName: "solve",
    starterCode: `function solve(nums, target) {\n  // Return [i, j] with i < j where nums[i] + nums[j] === target, else null\n  return null;\n}\n`,
    cases: [
      { label: "Basic pair", args: [[2, 7, 11, 15], 9], expected: [0, 1], hidden: false },
      { label: "No match", args: [[1, 2, 3], 10], expected: null, hidden: false },
      { label: "Duplicate values", args: [[3, 3], 6], expected: [0, 1], hidden: false },
      { label: "Negative numbers", args: [[-4, -1, 3, 9], 5], expected: [0, 3], hidden: true },
      { label: "Zero sum", args: [[5, -5, 2], 0], expected: [0, 1], hidden: true },
      { label: "Single element", args: [[42], 42], expected: null, hidden: true },
    ],
  },
  {
    id: "run-length-encode",
    title: "Run-Length Encoder",
    prompt:
      "Implement `solve(s)` that returns the run-length encoding of string `s` where each consecutive run of character `c` of length `k` becomes `${c}${k}` (e.g. `\"aaabbc\"` -> `\"a3b2c1\"`, `\"\"` -> `\"\"`).",
    functionName: "solve",
    starterCode: `function solve(s) {\n  // Return run-length encoded string, e.g. "aaabbc" -> "a3b2c1"\n  return "";\n}\n`,
    cases: [
      { label: "Mixed runs", args: ["aaabbc"], expected: "a3b2c1", hidden: false },
      { label: "Single char", args: ["z"], expected: "z1", hidden: false },
      { label: "Empty string", args: [""], expected: "", hidden: false },
      { label: "Alternating", args: ["abab"], expected: "a1b1a1b1", hidden: true },
      { label: "Long run", args: ["xxxxxxxxxxxx"], expected: "x12", hidden: true },
      { label: "Case sensitive", args: ["AAaa"], expected: "A2a2", hidden: true },
    ],
  },
];

export function selectPuzzle(seed: string, preferredId?: string | null): CodeSprintPuzzle {
  if (preferredId) {
    const found = CODE_SPRINT_PUZZLES.find((p) => p.id === preferredId);
    if (found) return found;
  }
  const digest = crypto.createHash("sha256").update(seed).digest();
  const idx = digest[0] % CODE_SPRINT_PUZZLES.length;
  return CODE_SPRINT_PUZZLES[idx];
}

export function toPublicPuzzle(puzzle: CodeSprintPuzzle): PublicCodeSprintPuzzle {
  return {
    id: puzzle.id,
    title: puzzle.title,
    prompt: puzzle.prompt,
    functionName: puzzle.functionName,
    starterCode: puzzle.starterCode,
    totalTests: puzzle.cases.length,
    sampleCases: puzzle.cases
      .filter((c) => !c.hidden)
      .map((c) => ({
        label: c.label,
        args: c.args,
        expected: c.expected,
      })),
  };
}

const MAX_CODE_CHARS = 16_000;
const VM_TIMEOUT_MS = 500;

export function evaluateCodeSubmission(
  puzzle: CodeSprintPuzzle,
  code: string
): CodeEvaluationResult {
  const started = performance.now();

  if (typeof code !== "string" || code.trim().length === 0) {
    return {
      passed: false,
      passedCount: 0,
      totalCount: puzzle.cases.length,
      runtimeMs: 1,
      error: "Code submission must be a non-empty string",
      caseResults: [],
    };
  }

  if (code.length > MAX_CODE_CHARS) {
    return {
      passed: false,
      passedCount: 0,
      totalCount: puzzle.cases.length,
      runtimeMs: 1,
      error: `Code submission exceeds maximum ${MAX_CODE_CHARS} characters`,
      caseResults: [],
    };
  }

  // Build isolated null-prototype VM context with string codeGeneration disabled
  const sandbox = Object.create(null) as Record<string, unknown>;
  const context = vm.createContext(sandbox, {
    name: "clutch-pot-code-sprint",
    codeGeneration: {
      strings: false,
      wasm: false,
    },
  });

  try {
    const wrapped = `"use strict";\n${code}\n;if (typeof solve !== "function") { throw new Error("Expected a function named solve(...)"); }\nglobalThis.__solve = solve;`;
    const script = new vm.Script(wrapped, { filename: "submission.js" });
    script.runInContext(context, { timeout: VM_TIMEOUT_MS });
  } catch (err) {
    return {
      passed: false,
      passedCount: 0,
      totalCount: puzzle.cases.length,
      runtimeMs: Math.max(1, Math.round(performance.now() - started)),
      error: err instanceof Error ? err.message : String(err),
      caseResults: [],
    };
  }

  const caseResults: CodeEvaluationResult["caseResults"] = [];
  let passedCount = 0;
  let timedOut = false;

  for (const tc of puzzle.cases) {
    if (timedOut) {
      caseResults.push({
        label: tc.hidden ? `Hidden test (${tc.label})` : tc.label,
        hidden: tc.hidden,
        passed: false,
        error: "Skipped after previous execution timeout (500ms cap)",
      });
      continue;
    }

    try {
      // Pass fresh JSON-cloned args into VM context so user code can't mutate host test objects
      const argsJson = JSON.stringify(tc.args);
      const invokeScript = new vm.Script(
        `JSON.stringify((() => { const __args = JSON.parse(${JSON.stringify(argsJson)}); const __res = globalThis.__solve(...__args); return __res === undefined ? null : __res; })())`,
        { filename: "case.js" }
      );
      const rawOut = invokeScript.runInContext(context, { timeout: VM_TIMEOUT_MS }) as string;
      const actual = rawOut === undefined ? undefined : (JSON.parse(rawOut) as unknown);
      const ok = isDeepStrictEqual(actual, tc.expected);
      if (ok) passedCount++;

      caseResults.push({
        label: tc.hidden ? `Hidden test (${tc.label})` : tc.label,
        hidden: tc.hidden,
        passed: ok,
        ...(tc.hidden ? {} : { actual, expected: tc.expected }),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes("timed out")) {
        timedOut = true;
      }
      caseResults.push({
        label: tc.hidden ? `Hidden test (${tc.label})` : tc.label,
        hidden: tc.hidden,
        passed: false,
        error: msg,
      });
    }
  }

  return {
    passed: passedCount === puzzle.cases.length,
    passedCount,
    totalCount: puzzle.cases.length,
    runtimeMs: Math.max(1, Math.round(performance.now() - started)),
    error: null,
    caseResults,
  };
}
