// Thompson NFA. A native regex validates syntax and evaluates single UTF-16
// code units only; it never gets the input string or a compound expression.
type Atom = { character: RegExp } | { assertion: "^" | "$" | "b" | "B" };
type Expression = Atom | { branches: Expression[][] } | { expression: Expression; min: number; max: number };
type State = { next: number; atom: Atom } | { edges: number[] } | { accept: true };
type Compiled = { states: State[]; start: number };
const maxPatternLength = 256;
const maxStates = 256;
const maxWork = 2_000_000;
const maxFrames = 128;
const maxTransitions = 1024;
export const REGEX_BUDGET_REASON = "正则匹配预算已耗尽，无法确认规则";

export class RegexWorkBudget {
  private remaining: number;
  constructor(work = maxWork) {
    this.remaining = Math.max(0, Math.min(maxWork, Math.floor(work || 0)));
  }
  spend(work: number) {
    if (this.remaining < work) { this.remaining = 0; return false; }
    this.remaining -= work;
    return true;
  }
}

export class RegexBudgetExceeded extends Error {
  constructor() { super(REGEX_BUDGET_REASON); }
}
const invalid = "正则表达式无效";
const unsupported = "不支持此正则表达式：仅支持字面、字符类、锚点、普通分组、分支和有限状态量词";
const cache = new Map<string, Compiled | string>();

// Reading an existing catalog only compiles native syntax. Never run it.
export function storedRegexIssue(pattern: string): string | undefined {
  if (!pattern || pattern.length > maxPatternLength) return invalid;
  try { new RegExp(pattern); } catch { return invalid; }
}

function compile(pattern: string): Compiled | string {
  const syntaxIssue = storedRegexIssue(pattern);
  if (syntaxIssue) return syntaxIssue;
  let i = 0;
  function group(depth: number): { branches: Expression[][] } {
    if (depth > 32) throw new Error(unsupported);
    const branches: Expression[][] = [[]];
    while (i < pattern.length && pattern[i] !== ")") {
      const start = i;
      const ch = pattern[i++];
      if (ch === "|") { branches.push([]); continue; }
      let item: Expression;
      if (ch === "^" || ch === "$") {
        branches[branches.length - 1].push({ assertion: ch });
        continue;
      }
      if (ch === "(") {
        if (pattern.slice(i, i + 2) === "?:") i += 2;
        else if (pattern[i] === "?") throw new Error(unsupported);
        item = group(depth + 1);
        if (pattern[i++] !== ")") throw new Error(invalid);
      } else {
        if (")*+?".includes(ch)) throw new Error(unsupported);
        let character: RegExp | undefined;
        if (ch === "[") {
          // A non-Unicode JS class ends at the first unescaped closing bracket.
          while (i < pattern.length) {
            const next = pattern[i++];
            if (next === "]") break;
            if (next === "\\") i++;
          }
        } else if (ch === "\\") {
          const escape = pattern[i++];
          if (escape === "b" || escape === "B") {
            branches[branches.length - 1].push({ assertion: escape });
            continue;
          }
          if (/[1-9]/.test(escape) || escape === "0" && /[0-9]/.test(pattern[i] ?? "")) throw new Error(unsupported);
          if (escape === "x" && /^[0-9a-fA-F]{2}/.test(pattern.slice(i))) i += 2;
          if (escape === "u" && /^[0-9a-fA-F]{4}/.test(pattern.slice(i))) i += 4;
          if (escape === "c") {
            if (/^[a-zA-Z]/.test(pattern[i] ?? "")) i++;
            else {
              // JS's invalid non-Unicode control escape is a backslash followed by c.
              i--;
              character = /\\/;
            }
          }
        }
        item = { character: character ?? new RegExp(pattern.slice(start, i)) };
      }
      let min = 1, max = 1;
      const quantifier = pattern[i];
      if (quantifier === "*" || quantifier === "+" || quantifier === "?") {
        min = quantifier === "+" ? 1 : 0;
        max = quantifier === "?" ? 1 : Infinity;
        i++;
        if (pattern[i] === "?") i++; // Laziness changes capture choice, not existence.
      } else if (quantifier === "{") {
        const range = /^\{(\d+)(?:(,)(\d*))?\}/.exec(pattern.slice(i));
        // Non-Unicode JS treats braces outside a complete quantifier as literal.
        // Leave a literal opening brace for the next atom; native syntax has
        // already rejected any real quantifier without an operand.
        if (range) {
          min = Number(range[1]);
          max = range[2] ? (range[3] ? Number(range[3]) : Infinity) : min;
          if (min > maxStates || (max !== Infinity && max > maxStates)) throw new Error(unsupported);
          i += range[0].length;
          if (pattern[i] === "?") i++;
        }
      }
      branches[branches.length - 1].push(min === 1 && max === 1 ? item : { expression: item, min, max });
    }
    return { branches };
  }

  try {
    const syntax = group(0);
    const states: State[] = [{ accept: true }];
    let expansionWork = 0;
    function add(state: State) {
      if (states.length >= maxStates) throw new Error(unsupported);
      return states.push(state) - 1;
    }
    function build(expr: Expression, next: number): number {
      // Bound the expansion itself, even for repeated branches that emit no states.
      if (++expansionWork > maxStates * 4) throw new Error(unsupported);
      if ("branches" in expr) {
        const starts = expr.branches.map(branch => branch.reduceRight((to, item) => build(item, to), next));
        return starts.length === 1 ? starts[0] : add({ edges: starts });
      }
      if ("expression" in expr) {
        if (expr.max === Infinity) {
          const loop = { edges: [next] };
          next = add(loop);
          loop.edges.push(build(expr.expression, next));
        } else {
          for (let n = expr.min; n < expr.max; n++) next = add({ edges: [next, build(expr.expression, next)] });
        }
        for (let n = 0; n < expr.min; n++) next = build(expr.expression, next);
        return next;
      }
      return add({ atom: expr, next });
    }
    const start = build(syntax, 0);
    return { states, start };
  } catch (error) { return error instanceof Error && error.message === invalid ? invalid : unsupported; }
}

function compiled(pattern: string) {
  const cached = cache.get(pattern);
  if (cached !== undefined) return cached;
  const result = compile(pattern);
  if (cache.size >= 128) {
    const first = cache.keys().next();
    if (!first.done) cache.delete(first.value);
  }
  if (pattern.length <= maxPatternLength) cache.set(pattern, result);
  return result;
}

export function safeRegexIssue(pattern: string): string | undefined {
  const result = compiled(pattern);
  return typeof result === "string" ? result : undefined;
}

function word(code: number) {
  return code >= 48 && code <= 57 || code >= 65 && code <= 90 ||
    code >= 97 && code <= 122 || code === 95;
}

type Frame = { seeds: number[]; transitions?: Map<number, Frame> };
type RuleSelection<Rule> =
  | { status: "matched"; rule: Rule }
  | { status: "unmatched" }
  | { status: "budget-exhausted"; ruleId: string };

export function firstRuleWithRegexBudget<Rule extends { id: string }>(rules: readonly Rule[],
  evaluate: (rule: Rule) => { matches: boolean; budgetExhausted?: true },
): RuleSelection<Rule> {
  for (const rule of rules) {
    const result = evaluate(rule);
    if (result.budgetExhausted) return { status: "budget-exhausted", ruleId: rule.id };
    if (result.matches) return { status: "matched", rule };
  }
  return { status: "unmatched" };
}

export type RegexMatchOutcome = "matched" | "unmatched" | "unsupported" | "budget-exhausted";

export function evaluateSafeRegex(pattern: string, value: string, budget = new RegexWorkBudget()): RegexMatchOutcome {
  if (!budget.spend(1)) return "budget-exhausted";
  const result = compiled(pattern);
  if (typeof result === "string") return "unsupported";
  const { states, start } = result;
  const seen = new Uint8Array(states.length), nextSeen = new Uint8Array(states.length);
  const queue: number[] = [];
  const enqueue = (index: number) => {
    if (!seen[index]) { seen[index] = 1; queue.push(index); }
  };

  // Reuse transitions between canonical sets of incoming states within this
  // match only. Long regular text usually repeats the same sets and code units,
  // but uncommon transitions go through the same bounded NFA, not native regex.
  const frames = new Map<string, Frame>();
  const intern = (seeds: number[]): Frame => {
    const key = seeds.join(",");
    const known = frames.get(key);
    if (known) return known;
    if (frames.size >= maxFrames) return { seeds };
    const frame: Frame = { seeds, transitions: new Map() };
    frames.set(key, frame);
    return frame;
  };
  let frame = intern([]);
  let transitions = 0;
  let previousWord = false;
  for (let pos = 0; pos <= value.length; pos++) {
    if (!budget.spend(1)) return "budget-exhausted"; // Even cached offsets cost work.
    const atStart = pos === 0, atEnd = pos === value.length;
    const code = atEnd ? -1 : value.charCodeAt(pos);
    const currentWord = word(code);
    const boundary = previousWord !== currentWord;
    previousWord = currentWord;
    const key = (code + 1) * 8 + (atStart ? 1 : 0) + (atEnd ? 2 : 0) + (boundary ? 4 : 0);
    const cached = frame.transitions?.get(key);
    if (cached) { frame = cached; continue; }

    // Account for clearing the two bitsets, reading canonical next states,
    // and visiting each incoming state. At most one enqueue per state/offset.
    if (!budget.spend(3 * states.length + frame.seeds.length)) return "budget-exhausted";
    seen.fill(0); nextSeen.fill(0);
    queue.length = 0;
    for (const seed of frame.seeds) enqueue(seed);
    enqueue(start); // Search from every offset; ^ itself restricts the offset.
    for (let j = 0; j < queue.length; j++) {
      if (!budget.spend(1)) return "budget-exhausted";
      const state = states[queue[j]];
      if ("accept" in state) return "matched";
      if ("edges" in state) {
        if (!budget.spend(state.edges.length)) return "budget-exhausted";
        for (const edge of state.edges) enqueue(edge);
        continue;
      }
      const { atom } = state;
      if ("assertion" in atom) {
        const a = atom.assertion;
        if (a === "^" ? atStart : a === "$" ? atEnd : boundary === (a === "b")) enqueue(state.next);
      } else if (!atEnd && atom.character.test(value[pos])) nextSeen[state.next] = 1;
    }
    if (atEnd) return "unmatched";
    const seeds: number[] = [];
    for (let n = 0; n < nextSeen.length; n++) if (nextSeen[n]) seeds.push(n);
    const next = intern(seeds);
    if (frame.transitions && transitions < maxTransitions) {
      frame.transitions.set(key, next);
      transitions++;
    }
    frame = next;
  }
  return "unmatched";
}

// The existing boolean API remains fail-closed. Selection passes a shared
// budget and stops explicitly rather than treating exhaustion as no match.
export function matchesSafeRegex(pattern: string, value: string, budget?: RegexWorkBudget): boolean {
  const result = evaluateSafeRegex(pattern, value, budget);
  if (budget && result === "budget-exhausted") throw new RegexBudgetExceeded();
  return result === "matched";
}
