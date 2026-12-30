export const formatMemory = (bytes: string | number) => {
	const size = Number(bytes);
	return size >= 2 ** 30
		? `${+(size / 2 ** 30).toFixed(2)} GB`
		: `${+(size / 2 ** 20).toFixed(1)} MB`;
};

export const formatCpu = (nanoCpus: string | number) => {
	const cpus = +(Number(nanoCpus) / 1e9).toFixed(2);
	return `${cpus} CPU${cpus === 1 ? "" : "s"}`;
};
