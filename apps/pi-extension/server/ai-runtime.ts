import { execFileSync } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";

import { isAIEndpointPath } from "../generated/ai/endpoints.ts";
import { resolveCommandFromWhichOutput } from "../generated/ai/providers/command-path.ts";
import type { SessionBridge } from "../generated/ai/session-bridge.ts";
import type { PullSessionBridgeConfig, PullSessionBridgeSends } from "../generated/ai/session-bridge-pull.ts";
import { isLoopbackHostHeader } from "../generated/loopback-host.ts";
import { handleApiNotFound, json, toWebRequest } from "./helpers.ts";
import { getLocalUrlHostname, isSshDetectedRemote } from "./network.ts";
import { isSshTunnelRequest } from "./this-machine.ts";

export interface PiAIRuntime {
	endpoints: Record<string, (req: Request) => Promise<Response>>;
	/** The review loop's carrier: the pull bridge's sends (mirrors packages/server/ai-runtime.ts); null without one. */
	sends: PullSessionBridgeSends | null;
	/**
	 * In a remote session only SSH turned on, with a bridge: what every request
	 * that is not the session's own tunnel gets (Ask AI through the agent SDKs,
	 * no bridge), which is what remote mode gives. Mirrors the Bun runtime's
	 * peer endpoints (packages/server/ai-runtime.ts).
	 */
	peerEndpoints?: Record<string, (req: Request) => Promise<Response>>;
	dispose: () => void;
}

export interface CreatePiAIRuntimeOptions {
	cwd?: string;
	getCwd?: () => string;
	/**
	 * "Ask this session": the in-process bridge to the Pi session that opened
	 * this server. With a bridge it is the ONLY Ask AI provider: SDK providers
	 * serve model catalogs to the agent-job launchers but are never offered or
	 * reachable for Ask AI.
	 */
	sessionBridge?: SessionBridge;
	/**
	 * The port this server listens on, once bound. Required for the bridge to
	 * answer: its requests must carry a loopback Host with exactly this port
	 * (DNS-rebinding guard). Undefined (not bound yet) refuses bridge requests.
	 */
	getServerPort?: () => number | undefined;
	/**
	 * The localhost subdomain this session is advertised at (#2184), accepted by
	 * the bridge beside the loopback names. Defaults to the configured one
	 * (getLocalUrlHostname), read here once; null accepts none.
	 */
	localHostname?: string | null;
	/**
	 * "Ask this session" over HTTP (session-bridge-pull.ts) for a host that
	 * cannot call this process directly. Pi itself always passes an in-process
	 * `sessionBridge`; this exists so both runtimes serve the same protocol.
	 * Ignored when `sessionBridge` is given. Callers keep it off in remote mode.
	 */
	pullSessionBridge?: PullSessionBridgeConfig;
}

function whichCmd(cmd: string): string | null {
	try {
		const bin = process.platform === "win32" ? "where" : "which";
		const output = execFileSync(bin, [cmd], {
			env: process.env,
			windowsHide: true,
			encoding: "utf-8",
			stdio: ["pipe", "pipe", "pipe"],
		});
		return resolveCommandFromWhichOutput(output);
	} catch {
		return null;
	}
}

export async function createPiAIRuntime(options: CreatePiAIRuntimeOptions = {}): Promise<PiAIRuntime | null> {
	try {
		const ai = await import("../generated/ai/index.ts");
		const cwd = options.cwd ?? process.cwd();
		const localHostname = options.localHostname !== undefined ? options.localHostname : getLocalUrlHostname();
		const registry = new ai.ProviderRegistry();
		const sessionManager = new ai.SessionManager();
		// Model discovery spawns the provider's CLI, so it runs on first explicit
		// activation (?activate= from a model picker) or the first session — never
		// at startup.
		const discovery = ai.createDeferredModelDiscovery();
		const deferModelDiscovery = discovery.defer;

		const registerSdkProviders = async (registry: InstanceType<typeof ai.ProviderRegistry>): Promise<void> => {
			try {
				await import("../generated/ai/providers/claude-agent-sdk.ts");
				const claudePath = whichCmd("claude");
				const provider = await ai.createProvider({
					type: "claude-agent-sdk",
					cwd,
					...(claudePath && { claudeExecutablePath: claudePath }),
				});
				const providerId = registry.register(provider);
				// A Claude session spawns its own `claude`, so it never waits on discovery
				// (~2s, up to 10s): the first Ask AI answer starts at once.
				deferModelDiscovery(providerId, provider, { blockSession: false });
			} catch {
				// Claude SDK not available.
			}

			try {
				await import("../generated/ai/providers/codex-app-server.ts");
				const codexPath = whichCmd("codex");
				if (codexPath) {
					const provider = await ai.createProvider({
						type: "codex-sdk",
						cwd,
						...(codexPath ? { codexExecutablePath: codexPath } : {}),
					});
					const providerId = registry.register(provider);
					deferModelDiscovery(providerId, provider);
				}
			} catch {
				// Codex not available.
			}

			try {
				await import("../generated/ai/providers/pi-sdk-node.ts");
				const piPath = whichCmd("pi");
				if (piPath) {
					const provider = await ai.createProvider({
						type: "pi-sdk",
						cwd,
						piExecutablePath: piPath,
					} as any);
					const providerId = registry.register(provider);
					// Deferred like Codex: fetchModels spawns `pi` (up to 10s), and
					// done eagerly it held every plain /api/ai/capabilities answer
					// until it finished. A Pi session spawns its own `pi` and runs on
					// Pi's default model when none is picked, so it never waits either.
					deferModelDiscovery(providerId, provider, { blockSession: false });
				}
			} catch {
				// Pi not available.
			}

			try {
				await import("../generated/ai/providers/opencode-sdk.ts");
				const opencodePath = whichCmd("opencode");
				if (opencodePath) {
					const provider = await ai.createProvider({
						type: "opencode-sdk",
						cwd,
					});
					const providerId = registry.register(provider);
					// Deferred like Codex: fetchModels spawns `opencode serve`, so it
					// must NOT run eagerly at startup — that spawned a server on every
					// session for every user with opencode installed, and interrupted
					// sessions orphaned it. The initializer runs on first explicit
					// activation (?activate= from the model picker) or first opencode
					// session.
					deferModelDiscovery(providerId, provider);
				}
			} catch {
				// OpenCode not available.
			}

			try {
				await import("../generated/ai/providers/qwen-sdk.ts");
				const qwenPath = whichCmd("qwen");
				if (qwenPath) {
					const provider = await ai.createProvider({
						type: "qwen-sdk",
						cwd,
						qwenExecutablePath: qwenPath,
					} as any);
					const providerId = registry.register(provider);
					// Discovery reads Qwen Code's settings.json (no process), and a
					// session runs on qwen's own default model when none is picked.
					deferModelDiscovery(providerId, provider, { blockSession: false });
				}
			} catch {
				// Qwen Code not available.
			}
		};

		const pullBridge = !options.sessionBridge && options.pullSessionBridge
			? ai.createPullSessionBridge(options.pullSessionBridge)
			: null;
		const sessionBridge = options.sessionBridge ?? pullBridge?.bridge;
		const bridgeProvider = sessionBridge ? new ai.SessionBridgeProvider(sessionBridge) : null;

		// A host session is attached: Ask AI goes to that session and nowhere
		// else. The bridge is the only Ask AI provider, so /api/ai/capabilities
		// lists only it (as the default) and /api/ai/session refuses any other
		// provider id, whatever the client saved. The SDK providers still
		// register, in a catalog-only registry, so the agent-job launchers keep
		// their discovered model lists (`?activate=<id>` reports them under
		// `catalogProviders`).
		const catalogRegistry = bridgeProvider ? new ai.ProviderRegistry() : null;
		if (bridgeProvider) registry.register(bridgeProvider, ai.SESSION_BRIDGE_PROVIDER_NAME);
		await registerSdkProviders(catalogRegistry ?? registry);

		const peerSessionManager = bridgeProvider && catalogRegistry && isSshDetectedRemote() ? new ai.SessionManager() : null;
		const peerEndpoints = peerSessionManager && catalogRegistry
			? ai.createAIEndpoints({
				registry: catalogRegistry,
				sessionManager: peerSessionManager,
				getCwd: options.getCwd,
				beforeProviderSession: discovery.beforeProviderSession,
				authorizeSessionBridgeRequest: () => false,
			})
			: undefined;

		return {
			...(peerEndpoints ? { peerEndpoints } : {}),
			endpoints: ai.createAIEndpoints({
				registry,
				...(catalogRegistry ? { catalogRegistry } : {}),
				sessionManager,
				getCwd: options.getCwd,
				beforeProviderSession: discovery.beforeProviderSession,
				authorizeSessionBridgeRequest: (req: Request) =>
					isLoopbackHostHeader(req.headers.get("host"), options.getServerPort?.(), localHostname),
				...(pullBridge ? { pullBridge } : {}),
			}),
			sends: pullBridge?.sends ?? null,
			dispose: () => {
				// Detach first: tearing the sessions down must not stop a turn the
				// Pi session is already running for us (the decision goes there next).
				bridgeProvider?.detach();
				sessionManager.disposeAll();
				peerSessionManager?.disposeAll();
				registry.disposeAll();
				catalogRegistry?.disposeAll();
				pullBridge?.dispose();
			},
		};
	} catch {
		return null;
	}
}

export async function handlePiAIRequest(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	runtime: PiAIRuntime | null,
): Promise<boolean> {
	if (!url.pathname.startsWith("/api/ai/")) return false;
	// A remote session only SSH turned on: its own tunnel gets the bridge, every other address the peer endpoints.
	const endpoints = runtime?.peerEndpoints && !isSshTunnelRequest(req) ? runtime.peerEndpoints : runtime?.endpoints;
	const handler = endpoints?.[url.pathname];

	if (handler) {
		try {
			const webReq = toWebRequest(req);
			const webRes = await handler(webReq);
			const headers: Record<string, string> = {};
			webRes.headers.forEach((value, key) => {
				headers[key] = value;
			});
			res.writeHead(webRes.status, headers);
			if (webRes.body) {
				const body = Readable.fromWeb(webRes.body as any);
				// A client that goes away (Stop, a superseding question, tab close)
				// must cancel the web stream so the endpoint's cancel() aborts the
				// in-flight turn, as it does on the Bun server. `pipe` alone only
				// unpipes and leaves the turn running; destroying the Node stream
				// cancels the web stream under it.
				res.on("close", () => {
					if (!body.destroyed) body.destroy();
				});
				body.pipe(res);
			} else {
				res.end();
			}
		} catch (err) {
			json(res, { error: err instanceof Error ? err.message : "AI endpoint error" }, 500);
		}
	} else if (runtime || !isAIEndpointPath(url.pathname)) {
		handleApiNotFound(res, url.pathname);
	} else if (url.pathname === "/api/ai/capabilities" && req.method === "GET") {
		json(res, { available: false, providers: [] });
	} else {
		json(res, { error: "AI backend not available" }, 503);
	}

	return true;
}
