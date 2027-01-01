// The route is added by hand in router.tsx, so the generated route types don't know it.
export const modelsPage = (deploy: boolean) => ({
	to: "/models" as string,
	search: (deploy ? { deploy } : {}) as never,
});
