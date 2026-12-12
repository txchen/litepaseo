import { AgentProviderSwitchError } from "@getpaseo/client/internal/daemon-client-core";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AgentPermissionResponseSchema, AgentProviderSwitchRequestSchema } from "@getpaseo/protocol/messages";
import { UnknownHostError } from "./hosts.ts";
import { withGenUiSystemPrompt } from "../shared/genui-prompt.ts";
import { saveMessageImages } from "./message-images.ts";
import { attachmentOwner, errorMessage, hostPath, type App, type RouteContext } from "./route-context.ts";
import type {
  AgentConfigChange,
  AgentConfigOptions,
  AgentFeatureOption,
  CheckoutWorktreeOption,
  CreateSessionRequest,
  ImportableSessionsResponse,
  ProjectOption,
  ProviderOption,
  SlashCommandOption,
} from "../shared/wire.ts";

/** Starting sessions, the composer's model/mode/feature switches, and controlling an agent. */
export function registerAgentRoutes(app: App, { store, hosts, attachments }: RouteContext) {
  // ---- New sessions ---------------------------------------------------------------------------
  /** Providers the host can start right now, read from the daemon's provider snapshot. */
  app.get("/api/hosts/:host/providers", async (c) => {
    const snapshot = await hosts.get(c.req.param("host")).api.providers.snapshot();
    const providers: ProviderOption[] = snapshot.entries
      .filter((entry) => entry.enabled !== false && entry.status !== "unavailable")
      .map((entry) => ({
        id: entry.provider,
        label: entry.label ?? entry.provider,
        status: entry.status,
        ...(entry.error ? { error: entry.error } : {}),
        ...(entry.shownModels ? { shownModels: entry.shownModels } : {}),
        defaultModeId: entry.defaultModeId ?? null,
        modes: (entry.modes ?? []).map((m) => ({
          id: m.id,
          label: m.label,
          ...(m.description ? { description: m.description } : {}),
        })),
        models: (entry.models ?? [])
          .filter((m) => m.isSelectable !== false)
          .map((m) => ({
            id: m.id,
            label: m.label,
            ...(m.description ? { description: m.description } : {}),
            ...(m.legacy === true ? { legacy: true } : {}),
            isDefault: m.isDefault === true,
            thinking: (m.thinkingOptions ?? []).map((t) => ({ id: t.id, label: t.label })),
            defaultThinkingId: m.defaultThinkingOptionId ?? null,
          })),
      }));
    return c.json(providers);
  });
  /** Projects the daemon knows, as starting points for a new session. */
  app.get("/api/hosts/:host/projects", async (c) => {
    const result = await hosts.get(c.req.param("host")).api.projects.list();
    const projects: ProjectOption[] = result.projects.map((p) => ({
      key: p.projectKey ?? p.projectId,
      name: p.projectCustomName || p.projectDisplayName,
      rootPath: p.projectRootPath,
      kind: p.projectKind,
    }));
    return c.json(projects);
  });
  /**
   * Starts a session. The browser's idempotency key travels to the daemon, so retrying after an
   * unknown outcome cannot create a second session.
   */
  app.post("/api/hosts/:host/agents", async (c) => {
    const input = z
      .object({
        idempotencyKey: z.string().uuid(),
        cwd: z.string().trim().min(1).max(4096),
        provider: z.string().trim().min(1).max(200).regex(/^[^/]+$/),
        model: z.string().trim().min(1).max(300).optional(),
        modeId: z.string().trim().min(1).max(200).optional(),
        thinkingOptionId: z.string().trim().min(1).max(200).optional(),
        featureValues: z.record(z.string(), z.unknown()).optional(),
        systemPrompt: z.string().max(100000).optional(),
        enableGenUi: z.boolean().optional(),
        toolPolicy: z.object({
          preapproved: z.array(z.discriminatedUnion("kind", [
            z.object({ kind: z.literal("tool"), name: z.string().trim().min(1).max(256) }),
            z.object({ kind: z.literal("mcp"), server: z.string().trim().min(1).max(256), tool: z.string().trim().min(1).max(256) }),
          ])).max(100),
          unmatched: z.enum(["ask", "deny"]),
        }).strict().optional(),
        prompt: z.string().max(100000).optional(),
        worktreeBranch: z.string().trim().min(1).max(200).optional(),
        worktree: z
          .discriminatedUnion("mode", [
            z.object({
              mode: z.literal("branch-off"),
              newBranch: z.string().trim().min(1).max(200),
              base: z.string().trim().min(1).max(200).optional(),
            }),
            z.object({
              mode: z.literal("checkout-branch"),
              branch: z.string().trim().min(1).max(200),
            }),
            z.object({
              mode: z.literal("checkout-pr"),
              prNumber: z.number().int().positive(),
            }),
          ])
          .optional(),
        workspaceId: z.string().trim().min(1).max(200).optional(),
        attachments: z
          .array(
            z.object({
              type: z.literal("text"),
              mimeType: z.literal("text/plain"),
              contextKind: z.string().max(100).optional(),
              title: z.string().max(300).nullable().optional(),
              text: z.string().max(500_000),
            }),
          )
          .max(5)
          .optional(),
        attachmentIds: z
          .array(z.string().uuid())
          .max(4)
          .refine((ids) => new Set(ids).size === ids.length)
          .optional(),
        clientMessageId: z.string().uuid().optional(),
      })
      .parse(await c.req.json()) satisfies CreateSessionRequest;
    const hostId = c.req.param("host");
    const { api, driver } = hosts.get(hostId);
    if (input.toolPolicy && driver.getLastServerInfoMessage?.()?.features?.toolPolicyEvaluation !== true)
      return c.json({ error: "This host cannot enforce tool policies.", delivery: "not-sent" }, 409);
    let prepared: { images: { data: string; mimeType: string }[]; attachments: unknown[] } = { images: [], attachments: [] };
    if (input.attachmentIds?.length) {
      try {
        prepared = await attachments.prepareForProvider(hosts, attachmentOwner(c), hostId, input.provider, input.attachmentIds);
      } catch (error) {
        return c.json({ error: errorMessage(error), delivery: "not-sent" }, 400);
      }
    }
    const allAttachments = [...(input.attachments ?? []), ...prepared.attachments];
    const hasInitialInput = !!input.prompt?.trim() || prepared.images.length > 0 || allAttachments.length > 0;
    const clientMessageId = input.clientMessageId ?? (hasInitialInput && prepared.images.length > 0 ? randomUUID() : undefined);
    try {
      let model = input.model;
      if (!model) {
        const snapshot = await api.providers.snapshot();
        const provider = snapshot.entries.find((p) => p.provider === input.provider && p.enabled !== false && p.status !== "unavailable");
        const models = provider?.models?.filter((m) => m.isSelectable !== false) ?? [];
        model = models.find((m) => m.isDefault)?.id ?? models[0]?.id;
        if (!model) return c.json({ error: "No selectable model is available for this provider. Refresh providers and select a model." }, 400);
      }
      const worktree = input.worktree ?? (input.worktreeBranch ? { mode: "branch-off" as const, newBranch: input.worktreeBranch } : undefined);
      const effectiveSystemPrompt = withGenUiSystemPrompt(input.systemPrompt, input.enableGenUi);
      const agent = input.workspaceId
        ? await driver.createAgent({
            idempotencyKey: input.idempotencyKey,
            workspaceId: input.workspaceId,
            cwd: input.cwd,
            provider: input.provider as never,
            model,
            ...(input.toolPolicy ? { toolPolicy: input.toolPolicy } : {}),
            ...(effectiveSystemPrompt ? { systemPrompt: effectiveSystemPrompt } : {}),
            ...(input.featureValues ? { featureValues: input.featureValues } : {}),
            ...(input.modeId ? { modeId: input.modeId } : {}),
            ...(input.thinkingOptionId ? { thinkingOptionId: input.thinkingOptionId } : {}),
            ...(hasInitialInput ? { initialPrompt: input.prompt ?? "" } : {}),
            ...(clientMessageId ? { clientMessageId } : {}),
            ...(prepared.images.length ? { images: prepared.images } : {}),
            ...(allAttachments.length ? { attachments: allAttachments as never } : {}),
          })
        : await api.agents.create({
            idempotencyKey: input.idempotencyKey,
            cwd: input.cwd,
            config: {
              provider: `${input.provider}/${model}`,
              ...(input.toolPolicy ? { toolPolicy: input.toolPolicy } : {}),
              ...(effectiveSystemPrompt ? { systemPrompt: effectiveSystemPrompt } : {}),
              ...(input.featureValues ? { featureValues: input.featureValues } : {}),
              ...(input.modeId ? { modeId: input.modeId } : {}),
              ...(input.thinkingOptionId ? { thinkingOptionId: input.thinkingOptionId } : {}),
            },
            ...(hasInitialInput ? { prompt: input.prompt ?? "" } : {}),
            ...(clientMessageId ? { clientMessageId } : {}),
            ...(prepared.images.length ? { images: prepared.images } : {}),
            ...(allAttachments.length ? { attachments: allAttachments as never } : {}),
            ...(worktree ? { worktree } : {}),
          });
      if (clientMessageId && prepared.images.length) {
        saveMessageImages(store, hostId, agent.id, clientMessageId, prepared.images);
      }
      if (input.attachmentIds?.length) attachments.consumed(input.attachmentIds);
      return c.json({ id: agent.id, key: `${hostId}:${agent.id}` }, 201);
    } catch (error) {
      return c.json(
        {
          error: error instanceof Error && error.message
            ? `Could not start the session: ${error.message}`
            : "Creation outcome unknown. Check the session list before retrying.",
        },
        502,
      );
    }
  });

  // ---- Fork conversation context --------------------------------------------------------------
  app.post("/api/hosts/:host/agents/:agent/fork-context", async (c) => {
    const { driver } = hosts.get(c.req.param("host"));
    if (typeof driver.buildAgentForkContext !== "function")
      return c.json({ error: "This host does not support forking conversations." }, 409);
    try {
      const res = await driver.buildAgentForkContext(c.req.param("agent"));
      if (res.error) return c.json({ error: res.error }, 409);
      return c.json({ attachment: res.attachment ?? null, itemCount: res.itemCount ?? 0 });
    } catch (error) {
      return c.json({ error: errorMessage(error, "Could not build fork context.") }, 502);
    }
  });

  // ---- Slash commands & skills for `/` autocomplete --------------------------------------------
  const mapCommands = (commands: { name: string; description?: string; argumentHint?: string; kind?: string }[]): SlashCommandOption[] =>
    commands.map((cmd) => ({
      name: cmd.name,
      description: cmd.description ?? "",
      argumentHint: cmd.argumentHint ?? "",
      kind: cmd.kind === "skill" ? "skill" : "command",
    }));

  app.get("/api/hosts/:host/agents/:agent/commands", async (c) => {
    const { driver } = hosts.get(c.req.param("host"));
    if (typeof driver.listCommands !== "function") return c.json([] satisfies SlashCommandOption[]);
    try {
      const res = await driver.listCommands({ agentId: c.req.param("agent") });
      return c.json(res.error ? [] : mapCommands(res.commands ?? []));
    } catch {
      return c.json([] satisfies SlashCommandOption[]);
    }
  });

  app.post("/api/hosts/:host/commands", async (c) => {
    const input = z
      .object({
        provider: z.string().trim().min(1).max(200),
        cwd: hostPath,
        model: z.string().trim().min(1).max(300).optional(),
        modeId: z.string().trim().min(1).max(200).optional(),
        thinkingOptionId: z.string().trim().min(1).max(200).optional(),
      })
      .parse(await c.req.json());
    const { driver } = hosts.get(c.req.param("host"));
    if (typeof driver.listCommands !== "function") return c.json([] satisfies SlashCommandOption[]);
    try {
      const res = await driver.listCommands({
        agentId: "__draft__",
        draftConfig: {
          provider: input.provider as never,
          cwd: input.cwd,
          ...(input.model ? { model: input.model } : {}),
          ...(input.modeId ? { modeId: input.modeId } : {}),
          ...(input.thinkingOptionId ? { thinkingOptionId: input.thinkingOptionId } : {}),
        },
      });
      return c.json(res.error ? [] : mapCommands(res.commands ?? []));
    } catch {
      return c.json([] satisfies SlashCommandOption[]);
    }
  });

  // ---- Existing git worktrees for a repository -------------------------------------------------
  app.get("/api/hosts/:host/worktrees", async (c) => {
    const cwd = hostPath.parse(c.req.query("cwd"));
    const { driver } = hosts.get(c.req.param("host"));
    if (typeof driver.listCheckoutWorktrees !== "function") return c.json([] satisfies CheckoutWorktreeOption[]);
    try {
      const worktrees = await driver.listCheckoutWorktrees(cwd);
      const out: CheckoutWorktreeOption[] = (worktrees ?? []).map((wt) => ({
        path: wt.path,
        branchName: wt.branchName ?? null,
        head: wt.head ?? null,
        createdAt: wt.createdAt,
        containsCwd: wt.containsCwd === true,
      }));
      return c.json(out);
    } catch (error) {
      return c.json({ error: errorMessage(error, "Could not list worktrees") }, 502);
    }
  });

  // ---- Branch suggestions for worktree creation ------------------------------------------------
  app.get("/api/hosts/:host/branches", async (c) => {
    const cwd = hostPath.parse(c.req.query("cwd"));
    const { driver } = hosts.get(c.req.param("host"));
    if (typeof driver.getBranchSuggestions !== "function") return c.json({ branches: [] as string[] });
    try {
      const res = await driver.getBranchSuggestions({ cwd });
      if (res.error) return c.json({ error: res.error }, 400);
      return c.json({ branches: res.branches ?? [] });
    } catch (error) {
      return c.json({ error: errorMessage(error, "Could not list branches") }, 502);
    }
  });

  // ---- Import existing CLI provider sessions ---------------------------------------------------
  app.get("/api/hosts/:host/importable-sessions", async (c) => {
    const { driver } = hosts.get(c.req.param("host"));
    if (typeof driver.fetchRecentProviderSessions !== "function")
      return c.json({ error: "This host does not support importing CLI sessions." }, 409);
    const cwd = c.req.query("cwd")?.trim() ? hostPath.parse(c.req.query("cwd")) : undefined;
    const provider = z.string().trim().min(1).max(100).optional().parse(c.req.query("provider") || undefined);
    const query = z.string().trim().max(200).optional().parse(c.req.query("q") || undefined);
    const rawLimit = Number(c.req.query("limit"));
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, Math.trunc(rawLimit)) : 50;
    try {
      const res = await driver.fetchRecentProviderSessions({
        ...(cwd ? { cwd } : {}),
        ...(provider ? { providers: [provider] } : {}),
        ...(query ? { query } : {}),
        limit,
      });
      const out: ImportableSessionsResponse = {
        entries: (res.entries ?? []).map((e) => ({
          providerId: e.providerId,
          providerLabel: e.providerLabel,
          providerHandleId: e.providerHandleId,
          cwd: e.cwd,
          title: e.title ?? null,
          firstPromptPreview: e.firstPromptPreview ?? null,
          lastPromptPreview: e.lastPromptPreview ?? null,
          lastActivityAt: e.lastActivityAt,
        })),
        ...(typeof res.filteredAlreadyImportedCount === "number"
          ? { filteredAlreadyImportedCount: res.filteredAlreadyImportedCount }
          : {}),
        ...(res.providerErrors?.length ? { providerErrors: res.providerErrors } : {}),
      };
      return c.json(out);
    } catch (error) {
      return c.json({ error: errorMessage(error, "Could not load CLI sessions") }, 502);
    }
  });

  app.post("/api/hosts/:host/import-session", async (c) => {
    const input = z
      .object({
        providerId: z.string().trim().min(1).max(200),
        providerHandleId: z.string().trim().min(1).max(500),
        cwd: hostPath.optional(),
        workspaceId: z.string().trim().min(1).max(200).optional(),
        newWorkspace: z.boolean().optional(),
      })
      .parse(await c.req.json());
    const hostId = c.req.param("host");
    const { driver } = hosts.get(hostId);
    if (typeof driver.importAgent !== "function")
      return c.json({ error: "This host does not support importing CLI sessions." }, 409);
    try {
      const agent = await driver.importAgent({
        providerId: input.providerId,
        providerHandleId: input.providerHandleId,
        ...(input.cwd ? { cwd: input.cwd } : {}),
        ...(input.newWorkspace ? { newWorkspace: true } : {}),
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      });
      return c.json({ id: agent.id, key: `${hostId}:${agent.id}` }, 201);
    } catch (error) {
      return c.json({ error: errorMessage(error, "Could not import session") }, 502);
    }
  });

  // ---- Composer: model, thinking, mode and provider features ---------------------------------
  /** What the open agent can switch to. Modes/features come from the live directory (no round trip). */
  app.get("/api/hosts/:host/agents/:agent/config", async (c) => {
    const client = hosts.get(c.req.param("host"));
    const facts = client.directory.facts(c.req.param("agent"));
    if (!facts) return c.json({ error: "Unknown agent" }, 404);
    const snapshot = await client.api.providers.snapshot();
    const entry = snapshot.entries.find((p) => p.provider === facts.provider);
    const options: AgentConfigOptions = {
      canManageProfiles: client.driver.getLastServerInfoMessage?.()?.features?.agentProfiles === true,
      canSwitchProvider: client.driver.getLastServerInfoMessage?.()?.features?.providerSwitching === true && typeof client.driver.switchAgentProvider === "function",
      ...(entry?.shownModels ? { shownModels: entry.shownModels } : {}),
      models: (entry?.models ?? [])
        .filter((m) => m.isSelectable !== false)
        .map((m) => ({
          id: m.id,
          label: m.label,
          thinking: (m.thinkingOptions ?? []).map((t) => ({ id: t.id, label: t.label })),
          ...(m.legacy === true ? { legacy: true } : {}),
          defaultThinkingId: m.defaultThinkingOptionId ?? null,
        })),
      modes: facts.availableModes.map((m) => ({ id: m.id, label: m.label, ...(m.description ? { description: m.description } : {}) })),
      features: facts.features.map((f): AgentFeatureOption =>
        f.type === "toggle"
          ? { type: "toggle", id: f.id, label: f.label, ...(f.tooltip ? { tooltip: f.tooltip } : {}), value: f.value }
          : {
              type: "select",
              id: f.id,
              label: f.label,
              ...(f.tooltip ? { tooltip: f.tooltip } : {}),
              value: f.value,
              options: f.options.map((o) => ({ id: o.id, label: o.label })),
            },
      ),
    };
    return c.json(options);
  });
  app.post("/api/hosts/:host/agents/:agent/config", async (c) => {
    const change = z
      .object({
        expectedProvider: z.string().min(1).max(200).optional(),
        model: z.string().min(1).max(300).optional(),
        thinkingOptionId: z.string().min(1).max(200).optional(),
        modeId: z.string().min(1).max(200).optional(),
        feature: z.object({ id: z.string().min(1).max(200), value: z.union([z.string().max(200), z.boolean()]) }).optional(),
      })
      .refine((v) => Object.entries(v).filter(([k, x]) => k !== "expectedProvider" && x !== undefined).length === 1)
      .parse(await c.req.json()) satisfies AgentConfigChange;
    const { driver } = hosts.get(c.req.param("host"));
    const agent = c.req.param("agent");
    const guard: [{ expectedProvider: string }] | [] = change.expectedProvider ? [{ expectedProvider: change.expectedProvider }] : [];
    let notice: unknown = null;
    if (change.model) await driver.setAgentModel(agent, change.model, ...guard);
    else if (change.thinkingOptionId) notice = await driver.setAgentThinkingOption(agent, change.thinkingOptionId, ...guard);
    else if (change.modeId) notice = await driver.setAgentMode(agent, change.modeId, ...guard);
    else if (change.feature) await driver.setAgentFeature(agent, change.feature.id, change.feature.value, ...guard);
    return c.json({ ok: true, notice });
  });

  app.post("/api/hosts/:host/agents/:agent/switch-provider", async (c) => {
    const host = c.req.param("host"), agent = c.req.param("agent");
    const { driver } = hosts.get(host);
    if (driver.getLastServerInfoMessage?.()?.features?.providerSwitching !== true || typeof driver.switchAgentProvider !== "function")
      return c.json({ error: "This host does not support provider switching.", delivery: "not-sent" }, 409);
    const input = z.object({
      provider: AgentProviderSwitchRequestSchema.shape.provider.min(1).max(200),
      model: z.string().min(1).max(300).optional(),
      modeId: z.string().min(1).max(200).optional(),
      thinkingOptionId: z.string().min(1).max(200).optional(),
      text: AgentProviderSwitchRequestSchema.shape.text,
      messageId: z.string().uuid(),
      attachmentIds: z.array(z.string().uuid()).max(4).refine(ids => new Set(ids).size === ids.length).default([]),
      activeTurnBehavior: z.literal("queue").optional(),
    }).refine(v => !!v.text.trim() || v.attachmentIds.length > 0).parse(await c.req.json());
    if (input.activeTurnBehavior === "queue" && driver.getLastServerInfoMessage?.()?.features?.agentMessageQueue !== true)
      return c.json({ error: "This host does not support queueing provider switches while a turn is running.", delivery: "not-sent" }, 409);
    let prepared;
    try {
      prepared = await attachments.prepareForTargetProvider(hosts, attachmentOwner(c), host, agent, input.provider, input.attachmentIds);
      if (prepared.images.length) saveMessageImages(store, host, agent, input.messageId, prepared.images);
    } catch (error) {
      return c.json({ error: errorMessage(error), delivery: "not-sent" }, 400);
    }
    try {
      const { attachmentIds, ...request } = input;
      const res = await driver.switchAgentProvider(agent, { ...request, ...prepared });
      attachments.consumed(attachmentIds);
      hosts.wakeTimeline(host, agent, true);
      return c.json({ status: res.deliveryStatus === "queued" ? "queued" : "switched", messageId: input.messageId, deliveryStatus: res.deliveryStatus ?? null });
    } catch (error) {
      if (error instanceof AgentProviderSwitchError)
        return c.json({ error: "Could not switch provider. Check that the target provider and model are available on this host.", delivery: "not-sent" }, 409);
      return c.json({ error: "Delivery outcome unknown. Refresh the conversation before retrying.", messageId: input.messageId }, 502);
    }
  });

  // ---- Controlling a running agent -----------------------------------------------------------
  app.post("/api/hosts/:host/agents/:agent/stop", async (c) => {
    await hosts.get(c.req.param("host")).driver.cancelAgent(c.req.param("agent"));
    return c.json({ status: "acknowledged" });
  });
  app.post("/api/hosts/:host/agents/:agent/permissions/:permission", async (c) => {
    const response = AgentPermissionResponseSchema.parse(await c.req.json());
    const agent = hosts.get(c.req.param("host")).api.agents.ref(c.req.param("agent"));
    await agent.refresh();
    if (!agent.pendingPermissions?.some((p) => p.id === c.req.param("permission")))
      return c.json({ error: "Permission no longer pending. Refresh the conversation." }, 409);
    await agent.respondToPermission({ requestId: c.req.param("permission"), response });
    return c.json({ status: "acknowledged" });
  });
  /** Marks a settled turn as seen (Paseo's attention flag), moving it out of "review". */
  app.post("/api/hosts/:host/agents/:agent/read", async (c) => {
    await hosts.get(c.req.param("host")).driver.clearAgentAttention(c.req.param("agent"));
    return c.json({ ok: true });
  });
  app.post("/api/hosts/:host/agents/:agent/title", async (c) => {
    const { title } = z.object({ title: z.string().trim().min(1).max(200) }).parse(await c.req.json());
    await hosts.get(c.req.param("host")).driver.updateAgent(c.req.param("agent"), { name: title });
    return c.json({ ok: true });
  });
  app.post("/api/hosts/:host/agents/:agent/archive", async (c) => {
    await hosts.get(c.req.param("host")).api.agents.ref(c.req.param("agent")).archive();
    return c.json({ ok: true });
  });

  // ---- Plugins whose daemon side LitePaseo drives ------------------------------------------------
  /**
   * next-input: the daemon appends a placeholder row after a completed turn; prediction runs only
   * when a client that shows the row asks. Only this one plugin method is reachable from here.
   */
  app.post("/api/hosts/:host/agents/:agent/suggestion", async (c) => {
    const { token } = z.object({ token: z.string().min(1).max(200) }).parse(await c.req.json());
    try {
      const output = (await hosts
        .get(c.req.param("host"))
        .driver.invokePluginRpc("next-input", "suggestions.predict", { agentId: c.req.param("agent"), token })) as {
        status?: string;
        text?: string;
      };
      return c.json({ status: String(output?.status ?? "error"), text: String(output?.text ?? "") });
    } catch (error) {
      if (error instanceof UnknownHostError) throw error;
      return c.json({ status: "unavailable", text: "" });
    }
  });
}
