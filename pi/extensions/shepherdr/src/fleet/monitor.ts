import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { AgentMonitor } from "../monitor.js";
import { type BackendConnection, isRexConnection } from "../rex/backend.js";
import { controllerTerminalId } from "../rex/env.js";
import { errorMessage, LOCAL_MACHINE, type MachineRuntime } from "./machine.js";
import { PI_RECONNECT_HINT } from "./reconnect.js";

interface FleetMonitorEvents {
	isAttached(): boolean;
	context(): ExtensionContext | undefined;
	changed(): void;
	refresh(): void;
	disconnected(reason: string): void;
}

/** Owns the local/remote monitoring adapter and its warning/recovery policy. */
export function createMachineMonitor(
	machine: string,
	runtime: MachineRuntime,
	client: BackendConnection,
	pi: ExtensionAPI,
	events: FleetMonitorEvents,
): AgentMonitor {
	const rex = isRexConnection(client);
	const selfPaneId = runtime.local ? controllerTerminalId() : undefined;
	return new AgentMonitor(pi, {
		client,
		machine,
		machineLabel: () =>
			runtime.localName ?? runtime.coreMachine?.name ?? LOCAL_MACHINE,
		onChange: () => events.changed(),
		onRefresh: () => events.refresh(),
		operatorPrefix: rex ? "rex" : "hc",
		onWarning: (issue) => {
			if (!events.isAttached()) return;
			if (!runtime.local && issue.state === "unavailable") {
				events.disconnected(issue.message);
				return;
			}
			runtime.monitoringIssue = {
				...issue,
				message: errorMessage(issue.message),
			};
			events.refresh();
			events
				.context()
				?.ui.notify(
					`${machine}: ${issue.message}${runtime.local ? "" : `\n${PI_RECONNECT_HINT}`}`,
					"warning",
				);
		},
		onRecovered: () => {
			if (!events.isAttached() || !runtime.monitoringIssue) return;
			delete runtime.monitoringIssue;
			events.refresh();
			if (runtime.monitor?.list().length)
				events
					.context()
					?.ui.notify(
						`${rex ? "Rex" : "Core"} monitoring restored: ${machine}`,
						"info",
					);
		},
		reconnect: runtime.local,
		...(client.reader ? { reader: client.reader } : {}),
		...(selfPaneId ? { selfPaneId } : {}),
	});
}
