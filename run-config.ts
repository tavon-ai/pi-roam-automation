// The Pi-wide template for the instructions before each automation's task.

import { obj, opt, type Static, str } from "@earendil-works/pi-roam/v1";
import { type ConfigState, defineConfigFile, type LayerRead } from "@earendil-works/pi-roam/v1/server";
import { automationPlugin } from "./plugin.ts";

const RunConfig = obj({ runPrompt: opt(str({ max: 20_000 })) });

export const RUN_CONFIG_REPORTER = automationPlugin.id("run-config");

export const RunConfigFile = defineConfigFile({
	name: "badlogic.automation.json",
	format: "jsonc",
	schema: RunConfig,
	display: { "/runPrompt": "present" },
	reporters: [RUN_CONFIG_REPORTER],
});

export const DEFAULT_RUN_PROMPT =
	'Scheduled task "{{name}}" (schedule {{schedule}}, {{timing}}, previous run {{previousRun}}). Do the task ' +
	"below now; your final answer is this run's report. If there is nothing worth reporting, answer with exactly " +
	"NO_REPLY (in a Discord channel's session nothing is posted).";

/** Which template is in effect. An empty template is still configured. */
export function effectiveRunPrompt({
	layers,
}: ConfigState<Static<typeof RunConfig>, Static<typeof RunConfig>>): string {
	return runPromptOf(layers.admin) ?? runPromptOf(layers.pi) ?? DEFAULT_RUN_PROMPT;
}

/** A layer's template, keeping its last good value while the layer is unreadable. */
function runPromptOf(layer: LayerRead<Static<typeof RunConfig>>): string | undefined {
	if (layer.kind === "read") return layer.value.runPrompt;
	if (layer.kind === "unreadable") return layer.held?.value.runPrompt;
	return undefined;
}
