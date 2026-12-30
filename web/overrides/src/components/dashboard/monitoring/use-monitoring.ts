import { api } from "~/utils/api";

export interface Limits {
	cpu: number;
	memory: number;
	disk: number;
}

export const useMonitoring = (serverId?: string, enabled = true) => {
	const utils = api.useUtils();
	const id = serverId ?? "local";
	// The router types are those of Dokploy, whose agent has other settings.
	const settings = api.server.getAgentSettings.useQuery(
		{ serverId: id },
		{ enabled },
	);
	const setup = api.server.setupMonitoring.useMutation();

	const save = async (limits: Limits) => {
		await setup.mutateAsync({ serverId: id, ...limits } as never);
		await Promise.all([
			utils.server.getAgentSettings.invalidate(),
			utils.server.getAgentMetrics.invalidate(),
			utils.server.getAgentLatestContainers.invalidate(),
			utils.server.getAgentContainerMetrics.invalidate(),
		]);
	};

	return {
		limits: settings.data as unknown as Limits | undefined,
		save,
		isPending: setup.isPending,
	};
};
