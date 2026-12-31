import type {
  ExtensionAPI,
  ExtensionCommandContext,
  RegisteredCommand,
  ExtensionToolContext,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fakeSubagents } from "./fake-subagents.ts";

export function fakeExtensionApi(events = fakeSubagents()) {
  const commands = new Map<
    string,
    Omit<RegisteredCommand, "name" | "sourceInfo">
  >();
  const tools = new Map<string, ToolDefinition>();
  type Handler = (
    event: unknown,
    ctx: {
      sessionManager: SessionManager;
      hasUI: boolean;
      ui: {
        setStatus(key: string, text: string | undefined): void;
        select(
          title: string,
          options: string[],
          opts?: { signal?: AbortSignal },
        ): Promise<string | undefined>;
      };
      abort(): void;
      shutdown(): void;
    },
  ) => Promise<void>;
  const handlers = new Map<string, Handler[]>();
  const statuses = new Map<string, string | undefined>();
  const statusCalls: [string, string | undefined][] = [];
  const active = new Set<string>();
  const notifications: string[] = [];
  const userMessages: { text: unknown; options: unknown }[] = [];
  const messages: {
    message: { content: string; customType: string; display: boolean };
    options: unknown;
  }[] = [];
  const confirmations: { title: string; message: string }[] = [];
  const selections: { title: string; options: string[] }[] = [];
  const api = {
    events,
    registerCommand(
      name: string,
      command: Omit<RegisteredCommand, "name" | "sourceInfo">,
    ) {
      commands.set(name, command);
    },
    registerTool(tool: ToolDefinition) {
      tools.set(tool.name, tool);
      if (tool.defaultActive !== false) active.add(tool.name);
    },
    getActiveTools: () => [...active],
    setActiveTools(names: string[]) {
      active.clear();
      for (const name of names) active.add(name);
    },
    on(event: string, handler: Handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      return () => {};
    },
    sendUserMessage(text: unknown, options: unknown) {
      userMessages.push({ text, options });
    },
    sendMessage(
      message: { content: string; customType: string; display: boolean },
      options: unknown,
    ) {
      messages.push({ message, options });
    },
  } as unknown as ExtensionAPI;
  const fake = Object.assign(api, {
    statuses,
    statusCalls,
    /** Texts of `ctx.ui.notify` in commands. */
    notifications,
    /** Calls of `ctx.abort()`. Without a hook, the turn settles at once. */
    aborts: 0,
    onAbort: undefined as (() => void) | undefined,
    /** Replaces `selectAnswer`, for example to keep a dialog open. */
    onSelect: undefined as
      | ((
          title: string,
          options: string[],
          signal: AbortSignal | undefined,
        ) => Promise<string | undefined>)
      | undefined,
    failStatus: false,
    /** The answer of `ctx.ui.select` in event handlers; undefined dismisses. */
    selectAnswer: undefined as string | undefined,
    /** Calls of `ctx.shutdown()`, from any handler or command. */
    shutdowns: 0,
    tools,
    commands,
    async callCommand(
      args: string,
      switchSession = async (_path: string) => ({ cancelled: false }),
    ) {
      const command = commands.get("patchmill-issue");
      if (!command) throw new Error("Unknown command patchmill-issue");
      await command.handler(args, { switchSession } as ExtensionCommandContext);
      return messages.at(-1)?.message.content;
    },
    async runCommand(name: string, args = "") {
      const command = commands.get(name);
      if (!command) throw new Error(`Unknown command ${name}`);
      await command.handler(args, {
        ui: { notify: (text: string) => notifications.push(text) },
        shutdown: () => {
          fake.shutdowns += 1;
        },
      } as unknown as ExtensionCommandContext);
    },
    userMessages,
    messages,
    confirmations,
    selections,
    async fire(event: string, payload: unknown = {}) {
      for (const handler of handlers.get(event) ?? [])
        await handler(payload, {
          sessionManager: SessionManager.inMemory(),
          hasUI: true,
          ui: {
            setStatus: (key, text) => {
              if (fake.failStatus) throw new Error("Stale UI context");
              statuses.set(key, text);
              statusCalls.push([key, text]);
            },
            select: async (title, options, opts) => {
              selections.push({ title, options });
              if (fake.onSelect)
                return fake.onSelect(title, options, opts?.signal);
              return fake.selectAnswer;
            },
          },
          abort: () => {
            fake.aborts += 1;
            if (fake.onAbort) fake.onAbort();
            else void fake.fire("agent_settled", { aborted: true });
          },
          shutdown: () => {
            fake.shutdowns += 1;
          },
        });
    },
    async callTool(
      name: string,
      params: unknown,
      options: { confirm?: boolean; select?: string } = { confirm: true },
    ) {
      const tool = tools.get(name);
      if (!tool) throw new Error(`Unknown tool ${name}`);
      const ctx = {
        ui: {
          select: async (title: string, choices: string[]) => {
            selections.push({ title, options: choices });
            return "select" in options ? options.select : choices[0];
          },
          confirm: async (title: string, message: string) => {
            confirmations.push({ title, message });
            return options.confirm;
          },
        },
      } as unknown as ExtensionToolContext;
      const result = await tool.execute(
        "test",
        params as any,
        undefined,
        undefined,
        ctx,
      );
      return result.content
        .map((part) => (part.type === "text" ? part.text : ""))
        .join("");
    },
  });
  return fake;
}
