import "~/lib/patch-dom-for-translation";
import {
	createRootRouteWithContext,
	Outlet,
	useRouterState,
} from "@tanstack/react-router";
import { ThemeProvider } from "next-themes";
import { SearchCommand } from "~/components/dashboard/search-command";
import { ErrorPage } from "~/components/shared/error-page";
import { SensitiveActionDialog } from "~/components/shared/sensitive-action-dialog";
import { Toaster } from "~/components/ui/sonner";
import { TooltipProvider } from "~/components/ui/tooltip";
import type { RouterContext } from "~/router";

const NavigationProgress = () => {
	const loading = useRouterState({ select: (s) => s.status === "pending" });
	if (!loading) return null;
	return (
		<div className="fixed inset-x-0 top-0 z-[9999] h-[3px] animate-pulse bg-blue-600 dark:bg-blue-400" />
	);
};

const Root = () => (
	<TooltipProvider>
		<ThemeProvider
			attribute="class"
			defaultTheme="light"
			enableSystem
			disableTransitionOnChange
		>
			<NavigationProgress />
			<Toaster />
			<SearchCommand />
			<SensitiveActionDialog />
			<Outlet />
		</ThemeProvider>
	</TooltipProvider>
);

export const Route = createRootRouteWithContext<RouterContext>()({
	component: Root,
	notFoundComponent: () => <ErrorPage statusCode={404} />,
	errorComponent: ({ error, reset }) => (
		<ErrorPage statusCode={500} error={error} onRetry={reset} />
	),
});
