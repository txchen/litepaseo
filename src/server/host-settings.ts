import { pluginScorecardGlance, pluginReviewNoteCount, pluginSafeLinks, pluginFundingLinks, pluginSafeHttpsUrl, pluginRevisions, type PluginListing, type PluginListingDetail } from "@getpaseo/protocol/plugin-registry";
import { runLifecycle, type LifecycleJob } from "./host-lifecycle.ts";
import type { Hono, Env } from "hono";
import { z } from "zod";
import { createHash } from "node:crypto";
import {
  MutableDaemonConfigPatchSchema,
  AgentSkillSelectionSchema,
} from "@getpaseo/protocol/messages";
import type { Hosts } from "./hosts.ts";
import type { HostProviderInfo, ProviderInstallationInfo, ProviderUpdateCheckResult, ProviderUpdateResult } from "../shared/wire.ts";

// A deliberately bounded projection: never return daemon credentials or environment overrides.
export const SETTINGS_KEYS = [
  "tools",
  "mcp",
  "browserTools",
  "appendSystemPrompt",
  "idleRuntimeCleanup",
  "resumeOnStartup",
  "resumePrompt",
  "autoArchiveAfterMerge",
  "enableTerminalAgentHooks",
  "agentProfiles",
  "terminalProfiles",
  "metadataGeneration",
  "providers",
  "usage",
  "relay",
  "pluginsEnabled",
] as const;
const providerKeys = ["shownModels", "enabled", "paseoTools", "additionalModels", "extends", "label", "command"];
const gates: Record<string, string> = {
  tools: "daemonToolsConfig",
  relay: "relayConfig",
  pluginsEnabled: "plugins",
  agentProfiles: "agentProfiles",
  idleRuntimeCleanup: "idleRuntimeCleanupSetting",
  resumeOnStartup: "resumeOnStartupSetting",
  resumePrompt: "resumeOnStartupSetting",
};
export function projectSettings(config: Record<string, any>) {
  const result: Record<string, any> = {};
  for (const key of SETTINGS_KEYS) if (config[key] !== undefined) result[key] = config[key];
  // Provider definitions can contain arbitrary secrets. Only expose the editable public subset.
  if (result.providers)
    result.providers = Object.fromEntries(
      Object.entries(result.providers).map(([id, value]) => {
        const p = value as Record<string, unknown>;
        return [
          id,
          Object.fromEntries(providerKeys.filter((k) => p[k] !== undefined).map((k) => [k, p[k]])),
        ];
      }),
    );
  return result;
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object")
    return (
      "{" +
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => JSON.stringify(k) + ":" + canonical(v))
        .join(",") +
      "}"
    );
  return JSON.stringify(value) ?? "null";
}
function retained(expected: unknown, actual: unknown, path = ""): boolean {
  if (actual === undefined && ((path === "metadataGeneration.instructions" && expected === "") ||
    (/^providers\.[^.]+\.shownModels$/.test(path) && Array.isArray(expected) && !expected.length))) return true;
  if (!expected || typeof expected !== "object" || Array.isArray(expected))
    return canonical(expected) === canonical(actual);
  return (
    (actual === undefined || (!!actual && typeof actual === "object")) &&
    Object.entries(expected).every(([k, v]) => retained(v, (actual as Record<string, unknown> | undefined)?.[k], `${path}.${k}`))
  );
}
/** A daemon provider snapshot entry as the settings page shows it: every provider, enabled or not. */
export function projectProviderEntry(entry: any): HostProviderInfo {
  return {
    id: entry.provider,
    label: entry.label ?? entry.provider,
    ...(entry.description ? { description: entry.description } : {}),
    ...(typeof entry.docsUrl === "string" && /^https?:\/\//.test(entry.docsUrl) ? { docsUrl: entry.docsUrl } : {}),
    source: entry.source === "custom" ? "custom" : "builtin",
    enabled: entry.enabled !== false,
    status: entry.status,
    ...(entry.error ? { error: entry.error } : {}),
    fetchedAt: entry.fetchedAt ?? null,
    ...(entry.shownModels ? { shownModels: entry.shownModels } : {}),
    defaultModeId: entry.defaultModeId ?? null,
    modes: (entry.modes ?? []).map((m: any) => ({
      id: m.id,
      label: m.label,
      ...(m.description ? { description: m.description } : {}),
    })),
    models: (entry.models ?? [])
      .filter((m: any) => m.isSelectable !== false)
      .map((m: any) => ({
        id: m.id,
        label: m.label,
        ...(m.description ? { description: m.description } : {}),
        ...(m.legacy === true ? { legacy: true } : {}),
        isDefault: m.isDefault === true,
        thinking: (m.thinkingOptions ?? []).map((t: any) => ({ id: t.id, label: t.label })),
        defaultThinkingId: m.defaultThinkingOptionId ?? null,
      })),
  };
}
const revision = (config: unknown) => createHash("sha256").update(canonical(config)).digest("hex");
const patchSchema = MutableDaemonConfigPatchSchema.pick(
  Object.fromEntries(SETTINGS_KEYS.map((k) => [k, true])) as Record<
    (typeof SETTINGS_KEYS)[number],
    true
  >,
).strict();
/** Registers the host settings routes; the returned function stops watching hosts (on dispose). */
export function registerHostSettings<E extends Env>(app: Hono<E>, hosts: Hosts) {
  const jobs = new Map<string, LifecycleJob>();
  const writers = new Map<string, Promise<void>>();
  // A removed host's finished job is unreachable (a host added again gets a new ID): drop it.
  const stopPruning = hosts.onHostsChanged(() => {
    for (const [host, job] of jobs) if (job.state !== "running" && !hosts.clients.has(host)) jobs.delete(host);
  });
  app.use("/api/hosts/:host/*", async (c, next) => {
    if (!((c.req.method === "PATCH" && c.req.path.endsWith("/settings")) || (c.req.method === "POST" && c.req.path.endsWith("/profiles")))) return next();
    const host = c.req.param("host"),
      previous = writers.get(host) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    writers.set(host, current);
    await previous;
    try {
      await next();
    } finally {
      release();
      if (writers.get(host) === current) writers.delete(host);
    }
  });
  app.post("/api/hosts/:host/profiles", async (c) => {
    const input = z.object({
      name: z.string().trim().min(1).max(100),
      provider: z.string().trim().min(1).max(200),
      model: z.string().trim().min(1).max(300).optional(),
      modeId: z.string().trim().min(1).max(200).optional(),
      thinkingOptionId: z.string().trim().min(1).max(200).optional(),
    }).strict().safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "Invalid profile: check the name and configuration fields." }, 400);
    const driver = hosts.get(c.req.param("host")).driver;
    if (driver.getLastServerInfoMessage()?.features?.agentProfiles !== true)
      return c.json({ error: "Agent profiles are unavailable on this host." }, 409);
    try {
      const { config } = await driver.getDaemonConfig();
      const profiles = config.agentProfiles ?? [];
      if (profiles.some(p => p.name.trim().toLowerCase() === input.data.name.toLowerCase()))
        return c.json({ error: "A profile with this name already exists." }, 409);
      const slug = input.data.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "profile";
      let id = slug;
      for (let suffix = 2; profiles.some(p => p.id === id); suffix++) id = `${slug}-${suffix}`;
      const profile = { id, ...input.data };
      const next = [...profiles, profile];
      await driver.patchDaemonConfig({ agentProfiles: next });
      const saved = await driver.getDaemonConfig();
      if (!retained(next, saved.config.agentProfiles))
        return c.json({ error: "The host did not retain the profiles. Reload host settings before retrying." }, 409);
      return c.json({ profile }, 201);
    } catch {
      return c.json({ error: "Could not save the profile. Reload host settings before retrying." }, 502);
    }
  });
  app.get("/api/hosts/:host/settings", async (c) => {
    const driver = hosts.get(c.req.param("host")).driver;
    const { config } = await driver.getDaemonConfig();
    const safe = projectSettings(config);
    const info = driver.getLastServerInfoMessage();
    return c.json({
      config: safe,
      revision: revision(safe),
      features: info?.features ?? {},
      version: info?.version ?? null,
      desktopManaged: info?.desktopManaged === true,
    });
  });
  app.patch("/api/hosts/:host/settings", async (c) => {
    const body = z
      .object({
        revision: z.string(),
        patch: patchSchema
          .extend({ removeProviders: z.array(z.string().regex(/^[a-z][a-z0-9-]*$/)).min(1).optional() })
          .strict(),
      })
      .strict()
      .safeParse(await c.req.json());
    if (!body.success)
      return c.json(
        {
          error: "Invalid host settings",
          issues: body.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        },
        400,
      );
    const driver = hosts.get(c.req.param("host")).driver;
    const features = driver.getLastServerInfoMessage()?.features as
      | Record<string, unknown>
      | undefined;
    const { removeProviders, ...patch } = body.data.patch;
    for (const key of Object.keys(patch))
      if (gates[key] && features?.[gates[key]] !== true)
        return c.json({ error: `This host does not support ${key}` }, 409);
    // Do not allow passthrough provider fields (credentials and environment overrides) through this public form.
    if (
      patch.providers &&
      Object.values(patch.providers).some((p) =>
        // The schema rejects non-object entries; stay safe should that ever loosen.
        !p || typeof p !== "object" || Object.keys(p).some((k) => !providerKeys.includes(k)),
      )
    )
      return c.json({ error: "Unsupported provider field" }, 400);
    const current = projectSettings((await driver.getDaemonConfig()).config);
    if (revision(current) !== body.data.revision)
      return c.json({ error: "Host settings changed elsewhere. Reload before saving." }, 409);
    if (removeProviders) {
      if (features?.providerRemoval !== true)
        return c.json({ error: "This host cannot remove providers. Update it first." }, 409);
      // Only custom providers (those extending a built-in) can go; built-ins can only be disabled.
      const unknown = removeProviders.find((id) => !current.providers?.[id]?.extends);
      if (unknown) return c.json({ error: `${unknown} is not a custom provider on this host` }, 400);
      if (patch.providers && removeProviders.some((id) => id in patch.providers!))
        return c.json({ error: "A provider cannot be changed and removed in the same save" }, 400);
    }
    if (patch.providers) {
      const publicProvider = z
        .object({
          shownModels: z.array(z.string().min(1)).optional(),
          enabled: z.boolean().optional(),
          label: z.string().trim().min(1).optional(),
          extends: z
            .enum(["claude", "codex", "copilot", "opencode", "pi", "omp", "acp"])
            .optional(),
          command: z.array(z.string().min(1)).min(1).optional(),
          paseoTools: z
            .object({
              enabled: z.boolean().optional(),
              disabledTools: z.array(z.string()).optional(),
            })
            .strict()
            .optional(),
          additionalModels: z
            .array(
              z
                .object({
                  id: z.string().min(1),
                  label: z.string().min(1),
                  description: z.string().optional(),
                  isDefault: z.boolean().optional(),
                  thinkingOptions: z.array(z.unknown()).optional(),
                })
                .passthrough(),
            )
            .optional(),
        })
        .strict();
      const valid = z
        .record(z.string().regex(/^[a-z][a-z0-9-]*$/), publicProvider)
        .safeParse(patch.providers);
      if (!valid.success)
        return c.json(
          { error: "Invalid provider settings: check provider IDs, model names and commands" },
          400,
        );
    }
    await driver.patchDaemonConfig(removeProviders ? { ...patch, removeProviders } : patch);
    const saved = projectSettings((await driver.getDaemonConfig()).config);
    const lingering = removeProviders?.find((id) => saved.providers?.[id] !== undefined);
    if (lingering)
      return c.json(
        { error: `The host did not remove ${lingering}. Some other changes may have applied; reload before retrying.` },
        409,
      );
    for (const [key, value] of Object.entries(patch)) {
      // Object patches merge, but every submitted field must survive the round trip.
      if (!retained(value, saved[key], key))
        return c.json(
          {
            error: `The host did not retain ${key}. Some other changes may have applied; reload before retrying.`,
          },
          409,
        );
    }
    return c.json({ config: saved, revision: revision(saved), features: features ?? {} });
  });
  /** Every provider the host knows (also disabled and unavailable ones), with catalogue freshness. */
  app.get("/api/hosts/:host/settings/providers", async (c) => {
    const snapshot = await hosts.get(c.req.param("host")).api.providers.snapshot();
    return c.json(snapshot.entries.map(projectProviderEntry));
  });
  /**
   * Re-fetches model catalogues. The daemon caches them until asked, so a model released after
   * it started stays hidden until this runs. It resolves once the daemon has finished fetching.
   */
  const refreshing = new Map<string, Promise<unknown>>();
  app.post("/api/hosts/:host/settings/providers/refresh", async (c) => {
    const hostId = c.req.param("host");
    const input = z
      .object({ providers: z.array(z.string().min(1).max(200)).min(1).max(50).optional() })
      .strict()
      .parse(await c.req.json().catch(() => ({})));
    const { api } = hosts.get(hostId);
    const key = hostId + "|" + (input.providers ? [...input.providers].sort().join(",") : "*");
    let pending = refreshing.get(key);
    if (!pending) {
      pending = api.providers
        .refresh(input.providers ? { providers: input.providers as never } : {})
        .finally(() => refreshing.delete(key));
      refreshing.set(key, pending);
    }
    await pending;
    const snapshot = await api.providers.snapshot();
    return c.json(snapshot.entries.map(projectProviderEntry));
  });
  app.get("/api/hosts/:host/provider-diagnostic/:provider", async (c) => {
    return c.json(
      await hosts.get(c.req.param("host")).driver.getProviderDiagnostic(c.req.param("provider")),
    );
  });
  app.get("/api/hosts/:host/settings/providers/:provider/installation", async (c) => {
    const driver = hosts.get(c.req.param("host")).driver;
    const provider = c.req.param("provider");
    const refresh = c.req.query("refresh") === "1";
    const features = driver.getLastServerInfoMessage()?.features as Record<string, unknown> | undefined;
    if (features?.providerInstallation !== true || typeof driver.inspectProviderInstallation !== "function") {
      return c.json({
        provider,
        installedVersion: null,
        canCheckUpdates: false,
        canUpdate: false,
      } satisfies ProviderInstallationInfo);
    }
    const res = await driver.inspectProviderInstallation(provider as never, { refresh });
    if (res.error) return c.json({ error: res.error }, 502);
    const inst = res.installation;
    const insp = inst?.inspection;
    return c.json({
      provider,
      installedVersion: insp?.status === "installed" ? (insp.version ?? null) : null,
      installUrl: inst?.installUrl ?? null,
      docsUrl: inst?.updateUrl ?? null,
      canCheckUpdates: !!inst,
      canUpdate: inst?.canUpdate === true,
      status: insp?.status,
      error: insp?.status === "error" ? insp.message : null,
    } satisfies ProviderInstallationInfo);
  });
  app.post("/api/hosts/:host/settings/providers/:provider/check-updates", async (c) => {
    const driver = hosts.get(c.req.param("host")).driver;
    const provider = c.req.param("provider");
    const features = driver.getLastServerInfoMessage()?.features as Record<string, unknown> | undefined;
    if (features?.providerInstallation !== true || typeof driver.checkProviderUpdates !== "function") {
      return c.json({ provider, status: "unsupported", message: "Host does not support provider update checks." } satisfies ProviderUpdateCheckResult);
    }
    const res = await driver.checkProviderUpdates(provider as never, { refresh: true });
    if (res.error) return c.json({ error: res.error }, 502);
    const check = res.updateCheck;
    if (!check) return c.json({ provider, status: "unsupported" } satisfies ProviderUpdateCheckResult);
    return c.json({
      provider,
      status: check.status,
      ...("versions" in check && check.versions ? { versions: check.versions } : {}),
      ...("message" in check && check.message ? { message: check.message } : {}),
    } satisfies ProviderUpdateCheckResult);
  });
  app.post("/api/hosts/:host/settings/providers/:provider/update", async (c) => {
    const driver = hosts.get(c.req.param("host")).driver;
    const provider = c.req.param("provider");
    const features = driver.getLastServerInfoMessage()?.features as Record<string, unknown> | undefined;
    if (features?.providerInstallation !== true || typeof driver.updateProvider !== "function") {
      return c.json({ error: "This host does not support updating providers." }, 409);
    }
    const res = await driver.updateProvider(provider as never);
    if (res.error) return c.json({ error: res.error }, 502);
    const op = res.update?.operation;
    if (!op) return c.json({ error: "Provider did not start an update." }, 502);
    return c.json({
      provider,
      status: op.status,
      id: op.id,
      startedAt: op.startedAt,
      ...("finishedAt" in op ? { finishedAt: op.finishedAt } : {}),
      ...("message" in op && op.message ? { message: op.message } : {}),
      ...(res.update?.output ? { output: res.update.output } : {}),
    } satisfies ProviderUpdateResult);
  });
  app.get("/api/hosts/:host/skills", async (c) =>
    c.json(await hosts.get(c.req.param("host")).driver.getAgentSkillsStatus()),
  );
  app.put("/api/hosts/:host/skills", async (c) => {
    const input = z
      .object({
        selection: AgentSkillSelectionSchema,
        confirmedRemovals: z.array(z.string()).optional(),
      })
      .strict()
      .parse(await c.req.json());
    return c.json(
      await hosts
        .get(c.req.param("host"))
        .driver.saveAgentSkillsSelection(input.selection, input.confirmedRemovals),
    );
  });

  app.get("/api/hosts/:host/plugins", async (c) => {
    const plugins = await hosts.get(c.req.param("host")).driver.listPlugins();
    return c.json(
      plugins.map(({ id, name, enabled, status, description, error, installation }) => {
        const identity = installation?.identity;
        const registryId = identity && "registry" in identity ? identity.registry?.id : undefined;
        return {
          id,
          name,
          enabled,
          status,
          description,
          error,
          ...(registryId ? { registryId } : {}),
        };
      }),
    );
  });
  app.post("/api/hosts/:host/plugins/:plugin/:action", async (c) => {
    const driver = hosts.get(c.req.param("host")).driver,
      id = c.req.param("plugin");
    if (!driver.getLastServerInfoMessage()?.features?.pluginManagement)
      return c.json({ error: "Plugin management is unavailable on this host" }, 409);
    const action = z.enum(["enable", "disable", "reload", "remove"]).parse(c.req.param("action"));
    if (action === "enable") await driver.enablePlugin(id);
    if (action === "disable") await driver.disablePlugin(id);
    if (action === "reload") await driver.reloadPlugin(id);
    if (action === "remove") await driver.removePlugin(id);
    return c.json({ ok: true });
  });
  app.post("/api/hosts/:host/plugins", async (c) => {
    const driver = hosts.get(c.req.param("host")).driver;
    if (!driver.getLastServerInfoMessage()?.features?.pluginSourceInstallation)
      return c.json({ error: "Plugin installation is unavailable on this host" }, 409);
    const input = z
      .object({ source: z.string().trim().min(1).max(4096) })
      .strict()
      .parse(await c.req.json());
    await driver.installPluginSource(input);
    return c.json({ ok: true });
  });
  app.get("/api/hosts/:host/clients", async (c) => {
    const { driver } = hosts.get(c.req.param("host"));
    if (driver.getLastServerInfoMessage?.()?.features?.connectedClients !== true || typeof driver.listConnectedClients !== "function")
      return c.json({ error: "Connected devices unsupported on this host" }, 409);
    try {
      const { sessions } = await driver.listConnectedClients();
      return c.json({ sessions: sessions.map(({ sessionId, isCurrentSession, name, platform, clientType, appVersion, transport, permissions, connectedAt, socketCount }) =>
        ({ sessionId, isCurrentSession, name, platform, clientType, appVersion, transport, permissions, connectedAt, socketCount })) });
    } catch { return c.json({ error: "Could not load connected devices" }, 502); }
  });
  function pluginMetadata(p: PluginListing, detail?: PluginListingDetail) {
    const glance = pluginScorecardGlance(p, detail);
    return {
      ...(glance.health || glance.review ? { scorecard: { ...glance, ...(glance.review ? { review: { ...glance.review, noteCount: pluginReviewNoteCount(p, detail) } } : {}) } } : {}),
      requirements: p.requirements, links: pluginSafeLinks(p), funding: pluginFundingLinks(p),
    };
  }
  app.get("/api/hosts/:host/plugin-registry", async (c) => {
    const driver = hosts.get(c.req.param("host")).driver;
    if (!driver.getLastServerInfoMessage()?.features?.pluginRegistry || typeof driver.listPluginRegistry !== "function")
      return c.json({ error: "Plugin gallery is unavailable on this host" }, 409);
    try {
      const idx = await driver.listPluginRegistry();
      return c.json({
        registryName: idx.registry.name,
        registryUrl: idx.registry.url,
        categories: idx.categories ?? [],
        featured: idx.featured ?? [],
        plugins: (idx.plugins ?? []).map((p) => ({
          id: p.id,
          name: p.name,
          description: p.description,
          categories: p.categories ?? [],
          author: { github: p.author.github, ...(p.author.name ? { name: p.author.name } : {}) },
          repositoryUrl: pluginSafeHttpsUrl(p.repository.url) ?? "",
          ...pluginMetadata(p),
          ...(p.license ? { license: p.license } : {}),
          ...(typeof p.installs === "number" ? { installs: p.installs } : {}),
          updatedAt: p.updatedAt,
          ...(p.artifact?.version ? { version: p.artifact.version } : {}),
        })),
      });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "Could not load plugin gallery" }, 502);
    }
  });
  app.get("/api/hosts/:host/plugin-registry/:owner/:name", async (c) => {
    const driver = hosts.get(c.req.param("host")).driver;
    if (!driver.getLastServerInfoMessage()?.features?.pluginRegistry || typeof driver.getRegistryPlugin !== "function")
      return c.json({ error: "Plugin gallery is unavailable on this host" }, 409);
    const id = `${c.req.param("owner")}/${c.req.param("name")}`;
    try {
      const p = await driver.getRegistryPlugin(id);
      return c.json({
        id: p.id,
        name: p.name,
        description: p.description,
        categories: p.categories ?? [],
        author: { github: p.author.github, ...(p.author.name ? { name: p.author.name } : {}) },
        repositoryUrl: pluginSafeHttpsUrl(p.repository.url) ?? "",
        ...(p.license ? { license: p.license } : {}),
        ...(typeof p.installs === "number" ? { installs: p.installs } : {}),
        updatedAt: p.updatedAt,
        ...(p.artifact?.version ? { version: p.artifact.version } : {}),
        ...pluginMetadata(p, p),
        health: p.health,
        review: p.review ? { ...p.review, reviewUrl: pluginSafeHttpsUrl(p.review.reviewUrl), policyUrl: pluginSafeHttpsUrl(p.review.policyUrl) } : undefined,
        history: pluginRevisions(p).map(r => ({ ...r, url: pluginSafeHttpsUrl(r.url), reviewUrl: pluginSafeHttpsUrl(r.reviewUrl) })),
        readme: p.readme ?? "",
      });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "Could not load plugin details" }, 502);
    }
  });
  app.get("/api/hosts/:host/status", async (c) =>
    c.json(await hosts.get(c.req.param("host")).driver.getDaemonStatus({ includeProviders: c.req.query("includeProviders") !== "0" })),
  );
  app.post("/api/hosts/:host/tailscale", async (c) => {
    const input = z.object({ enabled: z.boolean(), confirmed: z.boolean().optional() }).strict().parse(await c.req.json());
    const driver = hosts.get(c.req.param("host")).driver;
    if (!driver.getLastServerInfoMessage()?.features?.tailscale || typeof driver.setTailscaleEnabled !== "function")
      return c.json({ error: "Tailscale is unavailable on this host" }, 409);
    try {
      return c.json(await driver.setTailscaleEnabled(input.enabled, input.confirmed));
    } catch (error) {
      return c.json({ error: (error as Error).message || "Tailscale change failed" }, 409);
    }
  });
  app.get("/api/hosts/:host/lifecycle", (c) => c.json(jobs.get(c.req.param("host")) ?? null));
  app.post("/api/hosts/:host/lifecycle/:action", async (c) => {
    const host = c.req.param("host"),
      driver = hosts.get(host).driver;
    const action = z.enum(["restart", "update"]).parse(c.req.param("action"));
    const info = driver.getLastServerInfoMessage();
    if (!info?.features?.daemonStatusRpc)
      return c.json(
        { error: "This host cannot verify daemon restarts. Update it manually first." },
        409,
      );
    if (driver.getConnectionState().status !== "connected")
      return c.json({ error: "Host is not connected" }, 409);
    if (action === "update" && (info.desktopManaged || !info.features.daemonSelfUpdate))
      return c.json(
        {
          error: info.desktopManaged
            ? "Update this host through Paseo Desktop."
            : "Self-update is unavailable for this installation.",
        },
        409,
      );
    const existing = jobs.get(host);
    if (existing?.state === "running") return c.json(existing, 202);
    const job: LifecycleJob = { action, state: "running", phase: "Starting" };
    jobs.set(host, job);
    void runLifecycle(hosts, host, job);
    return c.json(job, 202);
  });
  return stopPruning;
}
