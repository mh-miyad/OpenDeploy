import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createRoute,
	createRouter,
	lazyRouteComponent,
	redirect,
} from "@tanstack/react-router";
import { createTRPCQueryUtils } from "@trpc/react-query";
import {
	guardSection,
	type InfraSection,
	toServerId,
} from "~/components/dashboard/infrastructure/sections";
import { Route as ServerRoute } from "~/routes/_app/infrastructure/$serverId/route";
import { Route as AppRoute } from "~/routes/_app/route";
import { api, links } from "~/utils/api";
import { routeTree } from "../../src/routeTree.gen";

const text = (value: unknown) =>
	typeof value === "string" && value ? value : undefined;

const ServerCare = lazyRouteComponent(
	() => import("~/components/dashboard/infrastructure/server-care"),
	"ServerCare",
);
const FilesRoute = createRoute({
	getParentRoute: () => AppRoute,
	path: "/files",
	validateSearch: (
		search: Record<string, unknown>,
	): { place?: string; path?: string } => ({
		place: text(search.place),
		path: text(search.path),
	}),
	component: lazyRouteComponent(
		() => import("~/components/dashboard/files/file-manager"),
		"FileManager",
	),
});
const ModelsRoute = createRoute({
	getParentRoute: () => AppRoute,
	path: "/models",
	validateSearch: (search: Record<string, unknown>): { deploy?: boolean } => ({
		deploy: search.deploy === true || undefined,
	}),
	component: lazyRouteComponent(
		() => import("~/components/dashboard/agents/agents-page"),
		"AgentsPage",
	),
});
const AgentsRoute = createRoute({
	getParentRoute: () => AppRoute,
	path: "/agents",
	beforeLoad: () => {
		throw redirect({ to: "/models" as string, replace: true });
	},
});
const CareRoute = createRoute({
	getParentRoute: () => ServerRoute,
	path: "/care",
	beforeLoad: ({ context, params }) =>
		guardSection(context.trpc, params.serverId, "care" as InfraSection),
	component: function Care() {
		const { serverId } = ServerRoute.useParams();
		return <ServerCare serverId={toServerId(serverId)} />;
	},
});
ServerRoute.addChildren({ ...(ServerRoute.children as object), CareRoute });
AppRoute.addChildren({
	...(AppRoute.children as object),
	FilesRoute,
	ModelsRoute,
	AgentsRoute,
});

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
		// The app shell scrolls inside its panel, not the window.
		scrollToTopSelectors: ["[data-scroll-restoration-id=app-main]"],
		defaultPreload: "intent",
		// Pages with a pendingComponent swap to it this soon, so the sidebar never points at a page that
		// isn't on screen. Faster loads skip it, and once shown it stays long enough not to flicker.
		defaultPendingMs: 100,
		defaultPendingMinMs: 200,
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
