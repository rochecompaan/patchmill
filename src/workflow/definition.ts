import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  parseDocument,
} from "yaml";

export type EndStatus = "done" | "needsInfo" | "unsuitable";
export type Target = { goto: string } | { end: EndStatus };
export type StepExit = {
  name: string;
  target: Target | "keep-waiting";
  guard?: string;
  when?: string;
  label?: string;
  code?: number;
};
type Common = { id: string; exits: StepExit[] };
export type Step =
  | (Common & {
      kind: "run" | "wait";
      script: string;
      cwd?: string;
      sets: string[];
    })
  | (Common & { kind: "prompt"; prompt: string; skill?: string; cwd?: string })
  | (Common & { kind: "ask"; question: string; unattended?: string });
export type WorkflowDefinition = {
  name: string;
  description: string;
  steps: Step[];
};

/** Holds every problem of the file, each with its file and field. */
export class WorkflowDefinitionError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(problems.join("\n"));
    this.name = "WorkflowDefinitionError";
    this.problems = problems;
  }
}

/** Names that scripts get as `PATCHMILL_<NAME>`, so `sets` cannot use them. */
export const FIXED_VARIABLES = [
  "WORKFLOW",
  "SCRIPTS",
  "ISSUE",
  "RUN_ID",
  "RUN_DIR",
  "HOST",
  "REPO",
  "BASE",
];

/** Step names, exit names, and workflow names. */
export const NAME = /^[a-z0-9-]+$/;
const SET_NAME = /^[A-Z][A-Z0-9_]*$/;
const CWD = /^(\$PATCHMILL_[A-Z][A-Z0-9_]*(?=\/|$))?[^$]*$/;
const EXIT_CODE = /^(0|[1-9]\d{0,2})$/;
const STATUSES = new Map<unknown, EndStatus>([
  ["done", "done"],
  ["needs-info", "needsInfo"],
  ["unsuitable", "unsuitable"],
]);

const KINDS = ["run", "prompt", "ask", "wait"] as const;
type Kind = (typeof KINDS)[number];
const EXITS_KEY = {
  run: "exit_codes",
  prompt: "agent_chooses",
  ask: "maintainer_chooses",
  wait: "exit_codes",
} as const;
const OTHER_KEYS: Record<Kind, string[]> = {
  run: ["cwd", "sets"],
  prompt: ["skill", "cwd"],
  ask: ["unattended"],
  wait: ["cwd", "sets"],
};

/** A value with a reported problem. Later checks skip it. */
const INVALID = Symbol("invalid");
type Fields = Map<string, unknown>;

const join = (path: string, key: string) => (path ? `${path}.${key}` : key);
const list = (words: readonly string[]) =>
  words.length < 3
    ? words.join(" and ")
    : `${words.slice(0, -1).join(", ")}, and ${words.at(-1)}`;

export function parseWorkflow(input: {
  text: string;
  file: string;
  folder: string;
}): WorkflowDefinition {
  const lines = new LineCounter();
  const document = parseDocument(input.text, {
    // `plain` reports a duplicate key with its field.
    uniqueKeys: false,
    prettyErrors: false,
    lineCounter: lines,
  });
  const syntax = document.errors.filter(
    (error) => error.code !== "TAG_RESOLVE_FAILED",
  );
  if (syntax.length > 0)
    throw new WorkflowDefinitionError(
      syntax.map(
        (error) =>
          `${input.file}: line ${lines.linePos(error.pos[0]).line}: ${error.message}`,
      ),
    );
  const reader = new Reader();
  const definition = reader.workflow(
    reader.plain(document.contents, ""),
    input.folder,
  );
  if (reader.problems.length > 0)
    throw new WorkflowDefinitionError(
      reader.problems.map((problem) => `${input.file}: ${problem}`),
    );
  return definition!;
}

function hasCustomTag(node: unknown): boolean {
  const { tag } = node as { tag?: string };
  return tag !== undefined && !tag.startsWith("tag:yaml.org,2002:");
}

/** Collects problems, so that one load reports all of them. */
class Reader {
  readonly problems: string[] = [];

  private report(path: string, message: string): typeof INVALID {
    this.problems.push(path ? `${path}: ${message}` : message);
    return INVALID;
  }

  /** The node as maps, arrays, and scalars, without aliases and custom tags. */
  plain(node: unknown, path: string): unknown {
    if (node === null) return null;
    if (isAlias(node)) return this.report(path, "YAML aliases are not allowed");
    if (hasCustomTag(node))
      return this.report(path, "YAML tags are not allowed");
    if (isSeq(node))
      return node.items.map((item, index) =>
        this.plain(
          item,
          (path === "steps" && stepPath(item)) || `${path}[${index}]`,
        ),
      );
    if (!isMap(node)) return isScalar(node) ? node.value : INVALID;
    const fields: Fields = new Map();
    for (const pair of node.items) {
      if (!isScalar(pair.key)) {
        this.report(path, "a key must be plain text");
        continue;
      }
      const key = String(pair.key.value);
      const field = join(path, key);
      if (hasCustomTag(pair.key))
        this.report(field, "YAML tags are not allowed");
      if (fields.has(key)) this.report(field, "duplicate key");
      else fields.set(key, this.plain(pair.value, field));
    }
    return fields;
  }

  private fields(value: unknown, path: string): Fields | undefined {
    if (value instanceof Map) return value as Fields;
    if (value !== INVALID) this.report(path, "must be a map");
    return undefined;
  }

  private unknownKeys(fields: Fields, path: string, known: string[]): void {
    for (const key of fields.keys())
      if (!known.includes(key)) this.report(join(path, key), "unknown key");
  }

  /** Text that is not blank. Reports a missing key only when `required`. */
  private text(
    fields: Fields,
    path: string,
    key: string,
    required = true,
  ): string | undefined {
    const value = fields.get(key);
    const field = join(path, key);
    if (!fields.has(key)) {
      if (required) this.report(field, "is required");
    } else if (typeof value === "string" && value.trim() !== "") return value;
    else if (value !== INVALID)
      this.report(field, "must be text that is not empty");
    return undefined;
  }

  /** `{ [key]: text }`, or nothing when the key is absent. */
  private optional<K extends string>(
    fields: Fields,
    path: string,
    key: K,
  ): { [P in K]?: string } {
    const value = this.text(fields, path, key, false);
    return (value === undefined ? {} : { [key]: value }) as {
      [P in K]?: string;
    };
  }

  workflow(value: unknown, folder: string): WorkflowDefinition | undefined {
    const fields = this.fields(value, "");
    if (!fields) return undefined;
    this.unknownKeys(fields, "", ["name", "description", "steps"]);
    const name = this.text(fields, "", "name");
    if (name !== undefined && name !== folder)
      this.report("name", `must be "${folder}", the name of its folder`);
    const description = this.text(fields, "", "description");
    return {
      name: name ?? "",
      description: description ?? "",
      steps: this.steps(fields),
    };
  }

  private steps(fields: Fields): Step[] {
    const value = fields.get("steps");
    if (value === INVALID) return [];
    if (!Array.isArray(value) || value.length === 0) {
      this.report("steps", "needs one or more steps");
      return [];
    }
    const ids = value.map((item: unknown) =>
      item instanceof Map ? (item as Fields).get("id") : undefined,
    );
    const steps = value.flatMap((item: unknown, index) => {
      const id = ids[index];
      const path = isName(id) ? `steps.${id}` : `steps[${index}]`;
      const step = this.fields(item, path);
      if (!step) return [];
      if (this.text(step, path, "id") !== undefined && !isName(id))
        this.report(`${path}.id`, NAME_RULE);
      if (isName(id) && ids.indexOf(id) !== index)
        this.report(`${path}.id`, `duplicate step "${id}"`);
      const next = ids[index + 1];
      return (
        this.step(step, path, {
          ids,
          next:
            index + 1 < ids.length ? { goto: String(next) } : { end: "done" },
        }) ?? []
      );
    });
    return steps;
  }

  private step(
    fields: Fields,
    path: string,
    around: { ids: unknown[]; next: Target },
  ): Step | undefined {
    const kinds = KINDS.filter((kind) => fields.has(kind));
    const kind = kinds[0];
    if (kinds.length !== 1 || kind === undefined) {
      this.report(
        path,
        `needs exactly one of ${list(KINDS)}, but has ${kinds.length ? list(kinds) : "none"}`,
      );
      return undefined;
    }
    this.unknownKeys(fields, path, [
      "id",
      kind,
      EXITS_KEY[kind],
      ...OTHER_KEYS[kind],
    ]);
    const text = this.text(fields, path, kind) ?? "";
    const common = {
      id: String(fields.get("id")),
      exits: this.exits(fields, path, kind, around),
    };
    if (kind === "ask") {
      const unattended = this.optional(fields, path, "unattended");
      if (
        unattended.unattended !== undefined &&
        fields.has("maintainer_chooses") &&
        !common.exits.some((exit) => exit.name === unattended.unattended)
      )
        this.report(`${path}.unattended`, `no exit "${unattended.unattended}"`);
      return { ...common, kind, question: text, ...unattended };
    }
    const cwd = this.optional(fields, path, "cwd");
    if (cwd.cwd !== undefined && !CWD.test(cwd.cwd))
      this.report(
        `${path}.cwd`,
        "must be a path that can start with one $PATCHMILL_<NAME>",
      );
    if (kind === "prompt")
      return {
        ...common,
        kind,
        prompt: text,
        ...this.optional(fields, path, "skill"),
        ...cwd,
      };
    return {
      ...common,
      kind,
      script: text,
      ...cwd,
      sets: this.sets(fields, path),
    };
  }

  private sets(fields: Fields, path: string): string[] {
    const value = fields.get("sets");
    if (!fields.has("sets") || value === INVALID) return [];
    if (!Array.isArray(value)) {
      this.report(`${path}.sets`, "must be a list of names");
      return [];
    }
    value.forEach((name: unknown, index) => {
      const field = `${path}.sets[${index}]`;
      if (name === INVALID) return;
      if (typeof name !== "string" || !SET_NAME.test(name))
        this.report(field, "must have capitals, digits, and underscores only");
      else if (FIXED_VARIABLES.includes(name))
        this.report(field, `${name} is a fixed name`);
      else if (value.indexOf(name) !== index)
        this.report(field, `duplicate name "${name}"`);
    });
    return value as string[];
  }

  private exits(
    fields: Fields,
    path: string,
    kind: Kind,
    around: { ids: unknown[]; next: Target },
  ): StepExit[] {
    const key = EXITS_KEY[kind];
    const field = `${path}.${key}`;
    if (!fields.has(key)) {
      if (kind === "ask" || kind === "wait") this.report(field, "is required");
      return [
        {
          name: "done",
          ...(kind === "run" ? { code: 0 } : {}),
          target: around.next,
        },
      ];
    }
    const choices = this.fields(fields.get(key), field);
    if (!choices) return [];
    if (choices.size === 0) {
      this.report(field, "needs one or more exits");
      return [];
    }
    const exits: StepExit[] = [];
    for (const [choice, value] of choices) {
      const exitPath = `${field}.${choice}`;
      const exit = this.exit(choice, value, exitPath, kind, around.ids);
      if (!exit) continue;
      if (exits.some((other) => other.name === exit.name && exit.name !== ""))
        this.report(`${exitPath}.name`, `duplicate exit "${exit.name}"`);
      if (
        exit.label !== undefined &&
        exits.some((other) => other.label === exit.label)
      )
        this.report(`${exitPath}.label`, `duplicate label "${exit.label}"`);
      exits.push(exit);
    }
    if (kind === "wait" && exits.length === choices.size) {
      const waiting = exits.filter((exit) => exit.target === "keep-waiting");
      if (waiting.length === 0)
        this.report(field, "needs an exit with keep_waiting");
      if (waiting.length === exits.length)
        this.report(field, "needs an exit without keep_waiting");
    }
    return exits;
  }

  private exit(
    choice: string,
    value: unknown,
    path: string,
    kind: Kind,
    ids: unknown[],
  ): StepExit | undefined {
    const byCode = kind === "run" || kind === "wait";
    if (byCode && (!EXIT_CODE.test(choice) || Number(choice) > 255))
      this.report(path, "must be an exit code from 0 to 255");
    if (!byCode && !isName(choice)) this.report(path, NAME_RULE);
    const fields = this.fields(value, path);
    if (!fields) return undefined;
    const targets = [
      "goto",
      "end",
      ...(kind === "wait" ? ["keep_waiting"] : []),
    ];
    const detail = byCode ? "name" : kind === "prompt" ? "when" : "label";
    this.unknownKeys(fields, path, [...targets, "guard", detail]);
    const text = this.text(fields, path, detail);
    if (byCode && text !== undefined && !isName(text))
      this.report(`${path}.name`, NAME_RULE);
    const waits = kind === "wait" && fields.has("keep_waiting");
    if (waits && fields.has("guard"))
      this.report(`${path}.guard`, "not allowed with keep_waiting");
    const target = this.target(fields, path, targets, ids);
    return {
      name: byCode ? (text ?? "") : choice,
      ...(byCode ? { code: Number(choice) } : {}),
      ...(!byCode && text !== undefined ? { [detail]: text } : {}),
      ...this.optional(fields, path, "guard"),
      // A bad target is reported, so no caller sees this value.
      target: waits ? "keep-waiting" : (target ?? { end: "done" }),
    };
  }

  private target(
    fields: Fields,
    path: string,
    keys: string[],
    ids: unknown[],
  ): Target | undefined {
    const given = keys.filter((key) => fields.has(key));
    if (given.length !== 1) {
      // An unknown `keep_waiting` already has its own problem.
      if (given.length > 0 || !fields.has("keep_waiting"))
        this.report(path, `needs exactly one of ${list(keys)}`);
      return undefined;
    }
    const value = fields.get(given[0]!);
    if (value === INVALID) return undefined;
    const field = `${path}.${given[0]}`;
    if (given[0] === "goto") {
      if (typeof value === "string" && ids.includes(value))
        return { goto: value };
      this.report(field, `no step "${String(value)}"`);
    } else if (given[0] === "end") {
      const end = STATUSES.get(value);
      if (end !== undefined) return { end };
      this.report(field, "must be done, needs-info, or unsuitable");
    } else if (value !== true) this.report(field, "must be true");
    return undefined;
  }
}

const NAME_RULE = "must have only lowercase letters, digits, and hyphens";

function isName(value: unknown): value is string {
  return typeof value === "string" && NAME.test(value);
}

function stepPath(item: unknown): string | undefined {
  const id = isMap(item) ? item.get("id") : undefined;
  return isName(id) ? `steps.${id}` : undefined;
}
