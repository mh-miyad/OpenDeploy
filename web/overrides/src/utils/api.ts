import {
	createWSClient,
	httpBatchLink,
	httpLink,
	splitLink,
	TRPCClientError,
	type TRPCLink,
	wsLink,
} from "@trpc/client";
import { createTRPCReact } from "@trpc/react-query";
import { observable } from "@trpc/server/observable";
import superjson from "superjson";
import { fetchInPieces } from "~/lib/send-in-pieces";
import {
	isSensitiveVerificationError,
	requestSensitiveVerification,
	VERIFICATION_CANCELLED_MESSAGE,
} from "~/lib/sensitive-action";
import {
	isSignInRequirementError,
	SIGN_IN_REQUIREMENT_PATH,
} from "~/lib/sign-in-requirement";
import { rememberReason } from "~/lib/toast-reasons";

// The server is written in Rust, so there is no router type to infer from.
// biome-ignore lint/suspicious/noExplicitAny: see above
type AppRouter = any;

const url = "/api/trpc";
const transformer = superjson;

const wsClient = createWSClient({
	url: () =>
		`${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}/drawer-logs`,
	lazy: { enabled: true, closeMs: 3000 },
	retryDelayMs: () => 3000,
});

const sensitiveActionLink: TRPCLink<AppRouter> =
	() =>
	({ next, op }) =>
		observable((observer) => {
			let closed = false;
			let subscription = next(op).subscribe({
				next: (value) => observer.next(value),
				complete: () => observer.complete(),
				error: async (error) => {
					if (
						op.type === "subscription" ||
						!isSensitiveVerificationError(error)
					) {
						observer.error(error);
						return;
					}
					const verified = await requestSensitiveVerification();
					if (closed) return;
					if (!verified) {
						observer.error(
							TRPCClientError.from(new Error(VERIFICATION_CANCELLED_MESSAGE)),
						);
						return;
					}
					subscription = next(op).subscribe(observer);
				},
			});
			return () => {
				closed = true;
				subscription.unsubscribe();
			};
		});

const signInRequirementLink: TRPCLink<AppRouter> =
	() =>
	({ next, op }) =>
		observable((observer) =>
			next(op).subscribe({
				next: (value) => observer.next(value),
				complete: () => observer.complete(),
				error: (error) => {
					if (
						isSignInRequirementError(error) &&
						window.location.pathname !== SIGN_IN_REQUIREMENT_PATH
					) {
						window.location.assign(SIGN_IN_REQUIREMENT_PATH);
					}
					observer.error(error);
				},
			}),
		);

const reasonLink: TRPCLink<AppRouter> =
	() =>
	({ next, op }) =>
		observable((observer) =>
			next(op).subscribe({
				next: (value) => observer.next(value),
				complete: () => observer.complete(),
				error: (error) => {
					if (op.type === "mutation") rememberReason(error.message);
					observer.error(error);
				},
			}),
		);

export const links: TRPCLink<AppRouter>[] = [
	reasonLink,
	signInRequirementLink,
	sensitiveActionLink,
	splitLink({
		condition: (op) => op.type === "subscription",
		true: wsLink({ client: wsClient, transformer }),
		false: splitLink({
			condition: (op) =>
				op.input instanceof FormData || op.context.skipBatch === true,
			true: httpLink({ url, transformer, fetch: fetchInPieces }),
			// Long lists of ids would otherwise make addresses that proxies refuse.
			false: httpBatchLink({ url, transformer, maxURLLength: 6000 }),
		}),
	}),
];

// biome-ignore lint/suspicious/noExplicitAny: see AppRouter
export const api = createTRPCReact<AppRouter>() as any;

// biome-ignore lint/suspicious/noExplicitAny: see AppRouter
export type RouterInputs = any;
// biome-ignore lint/suspicious/noExplicitAny: see AppRouter
export type RouterOutputs = any;
