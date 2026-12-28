// One run of an automation: its task sent as the plugin's input to the main conversation (the main one of the moment,
// so a handoff's new conversation gets it) of the session its thing lives in now, as the server, with a request id per
// slot so a run sent again after a restart is placed once. A session archived skips the run; a thing moved to a place
// that is no session has nobody to wake. How it went is written back through the store (`ran`), which moves the
// automation to its next slot.

import {
	type Ctx,
	type EpochMs,
	isChordError,
	type PiRoamPrincipal,
	reportError,
	sessionOf,
	ThingPlace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type ServerRuntime, Things, WorkspaceKindOf } from "@earendil-works/pi-roam/v1/server";
import { SAID_MAX, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import type { AutomationId } from "./contract.ts";
import type { AutomationRow } from "./own.server.ts";
import { automationPlugin } from "./plugin.ts";
import { everyText, ONCE } from "./slots.ts";

/** Which run: a slot's (`due`: the slot's time) or one asked now (`at`: when it was asked). */
export type RunKind = { readonly kind: "slot"; readonly due: EpochMs } | { readonly kind: "now"; readonly at: EpochMs };

/** How a run went: sent, not sent (`error`: why), or its thing is no more. */
export type RunOutcome =
	| { readonly kind: "sent" }
	| { readonly kind: "failed"; readonly error: string }
	| { readonly kind: "gone" };

/** What a run needs of its store: the server's runtime (to act as the server) and where it writes how it went. */
export type RunDeps = {
	readonly runtime: ServerRuntime;
	readonly runPrompt: string;
	readonly ran: (
		automation: AutomationId,
		kind: RunKind,
		outcome: RunOutcome,
		ctx: Ctx<PiRoamPrincipal>,
	) => Promise<void>;
};

/** Why a run in an archived session failed. */
export const ARCHIVED = "the session is archived";

/** Why a run outside a session failed. */
const NO_SESSION = "it is in no session, so there is no agent to wake: move it into one";

const SENT: RunOutcome = { kind: "sent" };
const GONE: RunOutcome = { kind: "gone" };

/** Runs automation `row` once (`kind`) and writes how it went; never throws (a failure is the run's). */
export async function runAutomation(row: AutomationRow, kind: RunKind, deps: RunDeps, ctx: Ctx<PiRoamPrincipal>) {
	let outcome: RunOutcome;
	try {
		outcome = await deliver(row, kind, deps, ctx);
	} catch (error) {
		outcome = { kind: "failed", error: messageOf(error) };
	}
	try {
		await deps.ran(row.automation, kind, outcome, ctx);
	} catch (error) {
		// A stop or a reload meanwhile: the run is sent again at the next start, under the same request id.
		if (ctx.abortSignal?.aborted !== true) reportError(`automation: ${row.automation}'s run`, error, ctx);
	}
}

/** Sends `row`'s task to the session its thing lives in, as the server. */
function deliver(row: AutomationRow, kind: RunKind, { runtime, runPrompt }: RunDeps, ctx: Ctx<PiRoamPrincipal>) {
	return runtime.host.root(async (root): Promise<RunOutcome> => {
		const name = await (await root.get(Things, {})).nameOf({ thing: row.automation }, root);
		if (name === null) return GONE;
		const place = await placeOf(row.automation, root);
		// Its thing is there, and in no place that is live.
		if (place === undefined) return { kind: "failed", error: ARCHIVED };
		if ((await root.get(WorkspaceKindOf, { workspace: place })).kind.value !== SessionWorkspace.name)
			return { kind: "failed", error: NO_SESSION };
		await (await root.get(SessionControl, { session: sessionOf(place) })).send(
			{
				text: taskText(row, name, runPrompt).slice(0, SAID_MAX),
				author: { kind: "plugin", plugin: automationPlugin.name, name: `Schedule: ${name}` },
				requestId: `automation:${row.origin}:${kind.kind === "slot" ? kind.due : `now-${kind.at}`}`,
				whenBusy: "followUp",
			},
			root,
		);
		return SENT;
	}, ctx);
}

/** The live place thing `automation` lives in; none while it is archived. */
async function placeOf(automation: AutomationId, root: Ctx<PiRoamPrincipal>): Promise<WorkspaceId | undefined> {
	try {
		return (await root.get(ThingPlace, { thing: automation })).workspace.value;
	} catch (error) {
		if (isChordError(error, "forbidden")) return undefined;
		throw error;
	}
}

/** What a run of `row`, named `name`, asks the agent. Only the preamble is templated. */
export function taskText(row: AutomationRow, name: string, runPrompt: string): string {
	if (runPrompt === "") return row.task;
	const values = {
		name,
		schedule: row.automation,
		timing: row.every === ONCE ? "one-off task" : `every ${everyText(row.every)}; run ${row.runs + 1}`,
		previousRun: row.lastAt === 0 ? "none" : new Date(row.lastAt).toISOString(),
	};
	const preamble = runPrompt.replace(
		/\{\{(name|schedule|timing|previousRun)\}\}/g,
		(_match, field: keyof typeof values) => values[field],
	);
	return `${preamble}\n\n${row.task}`;
}

/** `error`'s words, at most 500 characters. */
function messageOf(error: unknown): string {
	return (error instanceof Error ? error.message : String(error)).slice(0, 500);
}
