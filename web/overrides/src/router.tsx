import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { createTRPCQueryUtils } from "@trpc/react-query";
import { api, links } from "~/utils/api";
import { routeTree } from "../../src/routeTree.gen";

export function getRouter() {
	const queryClient = new QueryClient({
		defaultOptions: {
			// Without it, what a loader just fetched is fetched again when the component mounts.
			queries: { staleTime: 5000 },
		},
	});
	const client = api.createClient({ links });
	const trpc = createTRPCQueryUtils({ queryClient, client });

	return createRouter({
		routeTree,
		context: { queryClient, trpc },
		scrollRestoration: true,
		defaultPreload: "intent",
		Wrap: ({ children }) => (
			<api.Provider client={client} queryClient={queryClient}>
				<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
			</api.Provider>
		),
	});
}

export type RouterContext = {
	queryClient: QueryClient;
	// biome-ignore lint/suspicious/noExplicitAny: the Rust server has no router type
	trpc: any;
};

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof getRouter>;
	}
}
