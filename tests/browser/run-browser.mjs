import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const suites = [
  ["review-findings-regression", 7],
  ["webhook-body-signature", 6],
  ["settings-i18n", 3],
  ["settings-contract", 3],
  ["recovery-status", 10],
  ["review-save-safety", 5],
  ["history-paging", 7],
  ["conditions-webhook", 2],
  ["action-lists", 5],
  ["action-templates", 5],
  ["i18n-source", 7],
  ["i18n-errors", 9],
  ["i18n-types", 3],
  ["i18n-transient", 7],
  ["i18n-boundaries", 5],
  ["unified-rules-and-tabs", 25],
  ["rule-management", 12],
  ["rule-versions", 2],
  ["rule-explanations", 5],
  ["rule-observation", 3],
  ["settings-setup", 3],
  ["batch1-ui-ux", 5],
  ["ux09-editors", 3],
  ["ux10-11-polish", 3],
  ["draft-targets", 5],
  ["settings-save-lifecycle", 14],
  ["hook-switch", 5],
  ["hook-rules", 4],
  ["rule-menu-layout", 23],
  ["hook-coverage", 5],
  ["lifecycle-rules", 3],
  ["workspace-rules", 4],
  ["launch-rules", 4],
].map(([name, count]) => ({ name, count, file: `tests/browser/${name}.js` }));
const requested = process.argv.slice(2);
if (requested.length === 1 && requested[0] === "--list") {
  console.log(suites.map(suite => `${suite.name} (${suite.count})`).join("\n"));
  process.exit(0);
}
const unknown = requested.filter(name => !suites.some(suite => suite.name === name));
if (unknown.length) {
  console.error(`Unknown browser suites: ${unknown.join(", ")}. Use --list to see available suites.`);
  process.exit(1);
}
const selected = requested.length ? suites.filter(suite => requested.includes(suite.name)) : suites;
const previewUrl = new URL("/?lang=zh-CN", process.env.BROWSER_TEST_URL || "http://127.0.0.1:4173").href;
const output = join(root, "test-results/browser");
const cli = join(root, "node_modules/@playwright/cli/playwright-cli.js");
const session = `hooks-browser-${process.pid}-${Date.now().toString(36)}`;
const report = { previewUrl, session, startedAt: new Date().toISOString(), suites: [] };
mkdirSync(output, { recursive: true });

function run(logName, ...args) {
  const result = spawnSync(process.execPath, [cli, `-s=${session}`, ...args], {
    cwd: root, encoding: "utf8", timeout: 180_000, maxBuffer: 10 * 1024 * 1024,
  });
  const log = join(output, `${logName}.log`);
  const text = (result.stdout || "") + (result.stderr || "");
  writeFileSync(log, text + (result.error ? `\n${result.error}\n` : ""));
  if (result.error || result.status !== 0) {
    throw new Error(`${args[0]} failed (${result.error || result.signal || result.status}); see ${log}`);
  }
  // The CLI can exit zero when a Playwright command reports an error.
  if (/^### Error\b/m.test(text)) throw new Error(`Playwright command failed; see ${log}`);
  return text;
}

function parseResults(text, expected) {
  const marker = /^### Result\r?\n/m.exec(text);
  if (!marker) throw new Error("Playwright did not return a Result section");
  const section = text.slice(marker.index + marker[0].length).split(/\r?\n### /, 1)[0];
  const results = JSON.parse(section.trim());
  if (!Array.isArray(results) || results.length !== expected) {
    throw new Error(`Expected ${expected} cases, received ${Array.isArray(results) ? results.length : "a non-array result"}`);
  }
  if (results.some(test => !test || typeof test.name !== "string" || !["passed", "failed"].includes(test.status))) {
    throw new Error("Invalid browser case result");
  }
  return results;
}

try {
  run("open", "open", previewUrl);
  for (const suite of selected) {
    const result = { ...suite, log: `test-results/browser/${suite.name}.log`, cases: [] };
    report.suites.push(result);
    try {
      // A fresh navigation resets language and unsaved dialogs between suites.
      run(`${suite.name}-goto`, "goto", previewUrl);
      result.cases = parseResults(run(suite.name, "run-code", `--filename=${suite.file}`), suite.count);
    } catch (error) {
      result.cases = [{ name: suite.name, status: "failed", message: String(error.message || error) }];
    }
    const passed = result.cases.filter(test => test.status === "passed").length;
    console.log(`${suite.name}: ${passed}/${suite.count} passed`);
  }
} catch (error) {
  report.suites.push({ name: "browser startup", cases: [{ name: "Open preview", status: "failed", message: String(error.message || error) }] });
} finally {
  try { run("close", "close"); }
  catch (error) {
    report.suites.push({ name: "browser cleanup", cases: [{ name: "Close owned session", status: "failed", message: String(error.message || error) }] });
  }
  const cases = report.suites.flatMap(suite => suite.cases);
  report.finishedAt = new Date().toISOString();
  report.expected = selected.reduce((total, suite) => total + suite.count, 0);
  report.passed = cases.filter(test => test.status === "passed").length;
  report.failed = cases.filter(test => test.status !== "passed").length;
  const xml = value => String(value).replace(/[<>&"']/g, char => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[char]);
  const junit = report.suites.map(suite => {
    const failures = suite.cases.filter(test => test.status !== "passed").length;
    return `<testsuite name="${xml(suite.name)}" tests="${suite.cases.length}" failures="${failures}">` + suite.cases.map(test =>
      `<testcase name="${xml(test.name)}" classname="${xml(suite.name)}">${test.status === "passed" ? "" : `<failure message="${xml(test.message || test.status)}"/>`}</testcase>`
    ).join("") + "</testsuite>";
  }).join("\n");
  writeFileSync(join(output, "results.json"), JSON.stringify(report, null, 2) + "\n");
  writeFileSync(join(output, "junit.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites tests="${cases.length}" failures="${report.failed}">\n${junit}\n</testsuites>\n`);
  console.log(`Browser results: ${report.passed} passed, ${report.failed} failed. Reports: test-results/browser/`);
  process.exitCode = report.failed ? 1 : 0;
}
