export interface Option {
	id: string;
	name: string;
}

export interface Model {
	id: string;
	name: string;
	about: string;
	bytes: number;
	license: string | null;
	downloads: number | null;
	published: string | null;
	page: string | null;
}

export interface Installed {
	composeId: string;
	name: string;
	model: string;
	voice: boolean;
	host: string | null;
	server: string;
	projectId: string;
	environmentId: string;
}

export interface Agent {
	agentId: string;
	composeId: string | null;
	name: string;
	instructions: string;
	greeting: string;
	color: string;
	sites: string[];
	speech: boolean;
	enabled: boolean;
}

export interface Overview {
	models: Model[];
	servers: Option[];
	environments: Option[];
	languages: Option[];
	installed: Installed[];
	agents: Agent[];
	panelUrl: string | null;
}

export interface Hardware {
	facts: {
		cpu: string;
		cores: number;
		memory: number;
		memoryFree: number;
		diskFree: number;
	};
	fits: Fit[];
}

export interface Fit {
	model: string;
	voice: boolean;
	level: "good" | "slow" | "tight" | "no";
	text: string;
}

export const gb = (megabytes: number) => `${(megabytes / 1024).toFixed(1)} GB`;
