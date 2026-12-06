/**
 * Pi SDK provider — bridges Plannotator's AI layer with Pi's coding agent.
 *
 * Spawns `pi --mode rpc` as a subprocess and communicates via JSONL over
 * stdio. No Pi SDK is imported — this is a thin protocol adapter.
 *
 * One subprocess per session. The user must have the `pi` CLI installed.
 */

import { BaseSession } from "../base-session.ts";
import { buildEffectivePrompt, buildSystemPrompt } from "../context.ts";
import {
	piCatalogFromRpc,
	piThinkingLevelsSupported,
	type CatalogModel,
	type PiRpcModel,
} from "@plannotator/core/model-catalog";
import { writeToChild, type ChildInput } from "@plannotator/core/child-input";
import type {
	AIMessage,
	AIProvider,
	AIProviderCapabilities,
	CreateSessionOptions,
	PiSDKConfig,
} from "../types.ts";
import {
	buildWindowsCommandScriptSpawnCommand,
	killWindowsProcessTree,
	resolveWindowsCommandShim,
} from "./command-path.ts";
import { createPiVersionProbe } from "./pi-version.ts";
import { askAiChildEnv } from "./ask-ai-env.ts";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const PROVIDER_NAME = "pi-sdk";

// ---------------------------------------------------------------------------
// JSONL subprocess wrapper
// ---------------------------------------------------------------------------

type EventListener = (event: Record<string, unknown>) => void;

/** Exported for the stdin-failure test (pi-sdk-stdin.test.ts). */
export class PiProcess {
	private proc: ReturnType<typeof Bun.spawn> | null = null;
	private listeners: EventListener[] = [];
	private pendingRequests = new Map<
		string,
		{
			resolve: (data: Record<string, unknown>) => void;
			reject: (err: Error) => void;
		}
	>();
	private nextId = 0;
	private buffer = "";
	private _alive = false;

	async spawn(piPath: string, cwd: string, extraArgs: readonly string[] = []): Promise<void> {
		const commandPath = resolveWindowsCommandShim(piPath);
		const args = ["--mode", "rpc", ...extraArgs];
		const command =
			buildWindowsCommandScriptSpawnCommand(commandPath, args) ?? [
				commandPath,
				...args,
			];
		try {
			// stderr is "ignore", not "pipe": we never read it, and an
			// un-drained stderr pipe deadlocks the child once its buffer fills
			// (same reasoning as codex-app-server.ts).
			this.proc = Bun.spawn(command, {
				cwd,
				// The LIVE env, never Bun's startup env (which still holds the
				// variables the CLI scrubbed, like the bridge token): see
				// packages/shared/child-env.ts. Plannotator's integration off
				// (ask-ai-env.ts): Pi's RPC mode reports `ctx.hasUI`, so the
				// Plannotator Pi extension would otherwise take this throwaway
				// process for a person's session and connect it to the Inbox.
				env: askAiChildEnv(),
				stdin: "pipe",
				stdout: "pipe",
				stderr: "ignore",
				windowsHide: true,
			});
		} catch (err) {
			const error = err instanceof Error ? err : new Error(String(err));
			this.handleProcessEnd(error);
			throw error;
		}
		this._alive = true;

		this.readStream();

		this.proc.exited.then(() => {
			this.handleProcessEnd(new Error("Pi process exited unexpectedly"));
		});
	}

	/**
	 * A pipe to the child broke: resolve it as a provider failure and reap the
	 * child, leaving `alive` false so the next query re-spawns.
	 */
	private failProcess(error: Error): void {
		const proc = this.proc;
		this.handleProcessEnd(error);
		if (proc) {
			try {
				if (!killWindowsProcessTree(proc.pid)) proc.kill();
			} catch {
				// Already gone.
			}
		}
	}

	private handleProcessEnd(error: Error): void {
		if (!this.proc && this.pendingRequests.size === 0) return;

		this._alive = false;
		this.proc = null;
		for (const [, pending] of this.pendingRequests) {
			pending.reject(error);
		}
		this.pendingRequests.clear();
		// Signal active query listeners so the drain loop exits with an error
		for (const listener of this.listeners) {
			listener({ type: "process_exited" });
		}
	}

	private async readStream(): Promise<void> {
		if (!this.proc?.stdout || typeof this.proc.stdout === "number") return;
		const reader = (this.proc.stdout as ReadableStream<Uint8Array>).getReader();
		const decoder = new TextDecoder();

		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;

				this.buffer += decoder.decode(value, { stream: true });
				const lines = this.buffer.split("\n");
				this.buffer = lines.pop() ?? "";

				for (const line of lines) {
					const trimmed = line.replace(/\r$/, "");
					if (!trimmed) continue;
					try {
						const parsed = JSON.parse(trimmed);
						this.routeMessage(parsed);
					} catch {
						// Ignore malformed lines
					}
				}
			}
		} catch {
			// Stream closed
		}
	}

	private routeMessage(msg: Record<string, unknown>): void {
		// Response to a command we sent
		if (msg.type === "response" && typeof msg.id === "string") {
			const pending = this.pendingRequests.get(msg.id);
			if (pending) {
				this.pendingRequests.delete(msg.id);
				if (msg.success === false) {
					pending.reject(new Error((msg.error as string) ?? "RPC error"));
				} else {
					pending.resolve((msg.data as Record<string, unknown>) ?? {});
				}
				return;
			}
		}

		// Agent event — forward to listeners
		for (const listener of this.listeners) {
			listener(msg);
		}
	}

	/**
	 * Send a command without waiting for a response.
	 *
	 * The write is guarded for the same reason the Node variant's is (#1378):
	 * the child can close the pipe between the liveness check and the write,
	 * and a raw EPIPE escaping here would surface as a synchronous throw at
	 * the caller (or an unhandled rejection out of write() or flush()) instead
	 * of a provider failure. Failing the process rejects anything in flight.
	 */
	send(command: Record<string, unknown>): void {
		const proc = this.proc;
		const stdin = proc?.stdin;
		if (!stdin || typeof stdin === "number") {
			this.failProcess(new Error("Pi process stdin is closed"));
			return;
		}
		// Bun.spawn stdin is a FileSink: a failed write throws, or rejects the
		// promise write() or flush() hands back, at once or later. Each reaches
		// failProcess once.
		writeToChild(stdin as ChildInput, `${JSON.stringify(command)}\n`, (err) => {
			// A late failure of a process already ended (or replaced) fails nothing new.
			if (this.proc !== proc) return;
			this.failProcess(
				new Error(
					`Pi process stdin write failed: ${err instanceof Error ? err.message : String(err)}`,
				),
			);
		});
	}

	/** Send a command and wait for the correlated response. */
	sendAndWait(
		command: Record<string, unknown>,
	): Promise<Record<string, unknown>> {
		const id = `req_${++this.nextId}`;
		return new Promise((resolve, reject) => {
			this.pendingRequests.set(id, { resolve, reject });
			this.send({ ...command, id });
		});
	}

	/** Register a listener for agent events (non-response messages). */
	onEvent(listener: EventListener): () => void {
		this.listeners.push(listener);
		return () => {
			const idx = this.listeners.indexOf(listener);
			if (idx >= 0) this.listeners.splice(idx, 1);
		};
	}

	get alive(): boolean {
		return this._alive;
	}

	kill(): void {
		this._alive = false;
		const proc = this.proc;
		this.proc = null;
		if (proc) {
			if (!killWindowsProcessTree(proc.pid)) {
				proc.kill();
			}
		}
		this.listeners.length = 0;
		for (const [, pending] of this.pendingRequests) {
			pending.reject(new Error("Process killed"));
		}
		this.pendingRequests.clear();
	}
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export class PiSDKProvider implements AIProvider {
	readonly name = PROVIDER_NAME;
	readonly capabilities: AIProviderCapabilities = {
		fork: false,
		resume: false,
		streaming: true,
		tools: true,
	};
	models?: CatalogModel[];

	private config: PiSDKConfig;
	private sessions = new Map<string, PiSDKSession>();
	private versionProbe = createPiVersionProbe(() => this.config.piExecutablePath ?? "pi");

	/** The installed pi's version, once `pi --version` has answered. */
	get toolVersion(): string | undefined {
		return this.versionProbe.version;
	}

	constructor(config: PiSDKConfig) {
		this.config = config;
	}

	async createSession(options: CreateSessionOptions): Promise<PiSDKSession> {
		const session = new PiSDKSession({
			systemPrompt: options.oneShot?.systemPrompt ?? buildSystemPrompt(options.context),
			cwd: options.cwd ?? this.config.cwd ?? process.cwd(),
			parentSessionId: null,
			piExecutablePath: this.config.piExecutablePath ?? "pi",
			model: options.model ?? this.config.model,
			reasoningEffort: options.reasoningEffort,
			oneShot: !!options.oneShot,
			thinkingLevelsSupported: async () => piThinkingLevelsSupported(await this.versionProbe.ensure()),
		});
		this.sessions.set(session.id, session);
		return session;
	}

	async forkSession(): Promise<never> {
		throw new Error(
			"Pi does not support session forking. " +
				"The endpoint layer should fall back to createSession().",
		);
	}

	async resumeSession(): Promise<never> {
		throw new Error("Pi does not support session resuming.");
	}

	/** The process reading the models, for `dispose`. */
	private discovery: PiProcess | undefined;

	dispose(): void {
		for (const session of this.sessions.values()) {
			session.killProcess();
		}
		this.sessions.clear();
		this.discovery?.kill();
	}

	/** Fetch available models from Pi. Call before registering the provider. */
	async fetchModels(): Promise<void> {
		const piPath = this.config.piExecutablePath ?? "pi";
		// `pi --version` runs alongside discovery; it decides whether thinking
		// levels are offered (see piThinkingLevelsSupported).
		const versionProbe = this.versionProbe.ensure();

		let proc: PiProcess | undefined;

		try {
			proc = new PiProcess();
			this.discovery = proc;
			await proc.spawn(piPath, this.config.cwd ?? process.cwd());

			const data = await Promise.race([
				proc.sendAndWait({ type: "get_available_models" }),
				new Promise<never>((_, reject) =>
					setTimeout(() => reject(new Error("Timeout")), 10_000),
				),
			]);

			const rawModels = (data as { models?: PiRpcModel[] }).models;
			if (Array.isArray(rawModels) && rawModels.length > 0) {
				// Levels are offered only once the version says pi takes them
				// session-scoped; the probe ran alongside get_available_models.
				const models = piCatalogFromRpc(rawModels, await versionProbe);
				if (models.length > 0) this.models = models;
			}
		} catch {
			// Pi not configured or no models available
		} finally {
			proc?.kill();
		}
	}
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

interface SessionConfig {
	systemPrompt: string;
	cwd: string;
	parentSessionId: string | null;
	piExecutablePath: string;
	/** Model in "provider/modelId" format, e.g. "anthropic/claude-haiku-4-5". */
	model?: string;
	/**
	 * A thinking level the selected model lists (`piSupportedThinkingLevels`).
	 * Unset means Auto: nothing is sent and pi keeps the user's default.
	 */
	reasoningEffort?: string;
	/** Whether the installed pi takes `set_thinking_level` session-scoped. */
	thinkingLevelsSupported: () => Promise<boolean>;
	/** A single judgment (`CreateSessionOptions.oneShot`). */
	oneShot?: boolean;
}

/**
 * Pi's arguments for a single judgment: no tools, no saved session, and none of
 * the person's extensions, skills or context files, which would load on every
 * PR. The model and thinking level go here too, not over RPC: before pi 0.84.3
 * RPC `set_model` rewrote the person's default model, which a background run
 * must never do. Low thinking unless told otherwise: Pi lowers it further for a
 * model that can't do it.
 */
export function piOneShotArgs(model: string | undefined, level: string | undefined): string[] {
	const args = ["--no-tools", "--no-session", "--no-extensions", "--no-skills", "--no-context-files"];
	const [provider, ...rest] = (model ?? "").split("/");
	if (provider && rest.length > 0) args.push("--provider", provider, "--model", rest.join("/"));
	args.push("--thinking", level ?? "low");
	return args;
}

class PiSDKSession extends BaseSession {
	private config: SessionConfig;
	private process: PiProcess | null = null;

	constructor(config: SessionConfig) {
		super({ parentSessionId: config.parentSessionId });
		this.config = config;
	}

	async *query(prompt: string): AsyncIterable<AIMessage> {
		const started = this.startQuery();
		if (!started) {
			yield BaseSession.BUSY_ERROR;
			return;
		}
		const { gen } = started;

		try {
			// Lazy-spawn subprocess
			if (!this.process || !this.process.alive) {
				// The version check runs alongside the spawn, and only when a
				// level was picked.
				const oneShot = this.config.oneShot === true;
				const levelAllowed = this.config.reasoningEffort && !oneShot
					? this.config.thinkingLevelsSupported().catch(() => false)
					: Promise.resolve(false);
				this.process = new PiProcess();
				await this.process.spawn(
					this.config.piExecutablePath,
					this.config.cwd,
					oneShot ? piOneShotArgs(this.config.model, this.config.reasoningEffort) : [],
				);

				// Set model if specified (format: "provider/modelId").
				// Note: before pi 0.84.3 RPC `set_model` also rewrote the user's
				// global default model (the same bug as `set_thinking_level`,
				// below). It is left as is here: picking a model is the
				// provider's core job, and that gate is a separate decision.
				if (this.config.model && !oneShot) {
					const [provider, ...rest] = this.config.model.split("/");
					const modelId = rest.join("/");
					if (provider && modelId) {
						try {
							await this.process.sendAndWait({
								type: "set_model",
								provider,
								modelId,
							});
						} catch {
							// Continue with Pi's default model
						}
					}
				}

				// Set the thinking level after the model: the levels a model
				// accepts depend on which model is selected. Only on a pi that
				// keeps it session-scoped (>= 0.84.3): older pi wrote it to the
				// user's global settings, so there the level is not offered
				// and, should one arrive anyway, not sent.
				if (this.config.reasoningEffort && (await levelAllowed)) {
					try {
						await this.process.sendAndWait({
							type: "set_thinking_level",
							level: this.config.reasoningEffort,
						});
					} catch {
						// Continue with Pi's own default thinking level
					}
				}

				// Get session ID
				try {
					const state = await this.process.sendAndWait({ type: "get_state" });
					if (typeof state.sessionId === "string") {
						this.resolveId(state.sessionId);
					}
				} catch {
					// Continue with placeholder ID
				}

				// If subprocess died during startup, surface the error immediately
				if (!this.process.alive) {
					yield {
						type: "error",
						error:
							"Pi process exited during startup. Check that Pi is configured correctly (API keys, models).",
						code: "pi_startup_error",
					};
					return;
				}
			}

			// Build effective prompt (prepend system prompt on first query)
			const effectivePrompt = buildEffectivePrompt(
				prompt,
				this.config.systemPrompt,
				this._firstQuerySent,
			);

			// Set up async queue to bridge callback events → async iterable
			const queue: AIMessage[] = [];
			let resolve: (() => void) | null = null;
			let done = false;

			const push = (msg: AIMessage) => {
				queue.push(msg);
				resolve?.();
			};

			const finish = () => {
				done = true;
				resolve?.();
			};

			const unsubscribe = this.process.onEvent((event) => {
				const mapped = mapPiEvent(event, this.id);
				for (const msg of mapped) {
					push(msg);
					if (
						msg.type === "result" ||
						(msg.type === "error" &&
							(event.type === "agent_end" || event.type === "process_exited"))
					) {
						finish();
					}
				}
			});

			// Send prompt — use sendAndWait to catch RPC-level rejections
			// (e.g. expired credentials, invalid session)
			try {
				await this.process.sendAndWait({
					type: "prompt",
					message: effectivePrompt,
				});
			} catch (err) {
				unsubscribe();
				yield {
					type: "error",
					error: `Pi rejected prompt: ${err instanceof Error ? err.message : String(err)}`,
					code: "pi_prompt_rejected",
				};
				return;
			}
			this._firstQuerySent = true;

			// Drain queue
			try {
				while (!done || queue.length > 0) {
					if (queue.length > 0) {
						yield queue.shift()!;
					} else {
						await new Promise<void>((r) => {
							resolve = r;
						});
						resolve = null;
					}
				}
			} finally {
				unsubscribe();
			}
		} catch (err) {
			yield {
				type: "error",
				error: err instanceof Error ? err.message : String(err),
				code: "provider_error",
			};
		} finally {
			this.endQuery(gen);
		}
	}

	abort(): void {
		if (this.process?.alive) {
			this.process.send({ type: "abort" });
		}
		super.abort();
	}

	/** Kill the subprocess. Called by the provider on dispose. */
	killProcess(): void {
		this.process?.kill();
		this.process = null;
	}
}

// ---------------------------------------------------------------------------
// Event mapping — shared with pi-sdk-node.ts
// ---------------------------------------------------------------------------

import { mapPiEvent } from "./pi-events.ts";
export { mapPiEvent } from "./pi-events.ts";

// ---------------------------------------------------------------------------
// Factory registration
// ---------------------------------------------------------------------------

import { registerProviderFactory } from "../provider.ts";

registerProviderFactory(
	PROVIDER_NAME,
	async (config) => new PiSDKProvider(config as PiSDKConfig),
);
