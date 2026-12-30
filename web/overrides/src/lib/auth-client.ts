export type AuthError = { message: string; code?: string };
// biome-ignore lint/suspicious/noExplicitAny: answers differ per call
type Result<T = any> = { data: T | null; error: AuthError | null };

const call = async <T>(
	path: string,
	body?: unknown,
	headers?: Record<string, string>,
): Promise<Result<T>> => {
	try {
		const response = await fetch(`/api/auth/${path}`, {
			method: body === undefined ? "GET" : "POST",
			credentials: "same-origin",
			headers: { "content-type": "application/json", ...headers },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const answer = await response.json().catch(() => null);
		return response.ok
			? { data: answer, error: null }
			: {
					data: null,
					error: {
						message:
							answer?.message ?? `The server answered ${response.status}.`,
						code: answer?.code,
					},
				};
	} catch {
		return {
			data: null,
			error: { message: "The server cannot be reached." },
		};
	}
};

const unavailable = async (): Promise<Result> => ({
	data: null,
	error: { message: "OpenDeploy does not support this sign-in method." },
});

const toBytes = (text: string) =>
	Uint8Array.from(
		atob(text.replaceAll("-", "+").replaceAll("_", "/")),
		(c) => c.charCodeAt(0),
	);

const toText = (bytes: ArrayBuffer) =>
	btoa(String.fromCharCode(...new Uint8Array(bytes)))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");

const ceremony = async <T>(work: () => Promise<Result<T>>) => {
	if (!window.PublicKeyCredential) {
		return {
			data: null,
			error: { message: "Passkeys need an HTTPS address and a recent browser." },
		};
	}
	try {
		return await work();
	} catch (error) {
		const cancelled =
			error instanceof DOMException && error.name === "NotAllowedError";
		return {
			data: null,
			error: {
				message: cancelled
					? "Cancelled, or no passkey was found."
					: error instanceof Error
						? error.message
						: "The passkey could not be used.",
				code: cancelled ? "AUTH_CANCELLED" : undefined,
			},
		};
	}
};

// biome-ignore lint/suspicious/noExplicitAny: the server sends WebAuthn options
type Options = any;

const addPasskey = ({ name }: { name?: string }) =>
	ceremony(async () => {
		const start = await call<Options>("passkey/register-options", {
			name: name || "Passkey",
		});
		if (start.error) return start;
		const options = start.data;
		const credential = (await navigator.credentials.create({
			publicKey: {
				...options,
				challenge: toBytes(options.challenge),
				user: { ...options.user, id: toBytes(options.user.id) },
				excludeCredentials: options.excludeCredentials.map(
					(c: { id: string }) => ({ type: "public-key", id: toBytes(c.id) }),
				),
			},
		})) as PublicKeyCredential;
		const response = credential.response as AuthenticatorAttestationResponse;
		return call("passkey/register", {
			client: toText(response.clientDataJSON),
			attestation: toText(response.attestationObject),
			transports: response.getTransports?.() ?? [],
		});
	});

const signInWithPasskey = () =>
	ceremony(async () => {
		const start = await call<Options>("passkey/sign-in-options", {});
		if (start.error) return start;
		const options = start.data;
		const credential = (await navigator.credentials.get({
			publicKey: { ...options, challenge: toBytes(options.challenge) },
		})) as PublicKeyCredential;
		const response = credential.response as AuthenticatorAssertionResponse;
		return call("passkey/sign-in", {
			id: credential.id,
			client: toText(response.clientDataJSON),
			data: toText(response.authenticatorData),
			signature: toText(response.signature),
		});
	});

type SignUp = {
	email: string;
	password: string;
	name: string;
	lastName?: string;
	setupToken?: string;
	callbackURL?: string;
	fetchOptions?: { headers?: Record<string, string> };
};

/** The calls the interface makes to better-auth, answered by the Rust server. */
export const authClient = {
	getSession: () => call("get-session"),
	signIn: {
		email: (input: { email: string; password: string }) =>
			call("sign-in/email", input),
		passkey: signInWithPasskey,
		sso: (_: object) => unavailable(),
		social: (_: object) => unavailable(),
	},
	signUp: {
		email: ({ fetchOptions, ...input }: SignUp) =>
			call("sign-up/email", input, fetchOptions?.headers),
	},
	signOut: () => call("sign-out", {}),
	twoFactor: {
		enable: (input: { password: string; issuer?: string }) =>
			call<{ totpURI: string; backupCodes: string[] }>(
				"two-factor/enable",
				input,
			),
		disable: (input: { password: string }) =>
			call("two-factor/disable", input),
		verifyTotp: (input: { code: string }) =>
			call("two-factor/verify-totp", input),
		verifyBackupCode: (input: { code: string }) =>
			call("two-factor/verify-totp", input),
		generateBackupCodes: (input: { password: string }) =>
			call<{ backupCodes: string[] }>(
				"two-factor/generate-backup-codes",
				input,
			),
	},
	passkey: {
		addPasskey,
		deletePasskey: (input: { id: string }) => call("passkey/delete", input),
	},
	organization: {
		setActive: (input: { organizationId: string }) =>
			call("organization/set-active", input),
		acceptInvitation: (input: { invitationId: string }) =>
			call("organization/accept-invitation", input),
		cancelInvitation: (input: { invitationId: string }) =>
			call("organization/cancel-invitation", input),
		removeMember: (input: {
			memberIdOrEmail: string;
			organizationId?: string;
		}) => call("organization/remove-member", input),
	},
	admin: {
		impersonateUser: (_: object) => unavailable(),
		stopImpersonating: () => unavailable(),
	},
	listAccounts: () => call("list-accounts"),
	linkSocial: (_: object) => unavailable(),
	unlinkAccount: (_: object) => unavailable(),
	requestPasswordReset: (_: object) => unavailable(),
	resetPassword: (_: object) => unavailable(),
	$fetch: <T>(path: string, options: { body?: unknown }) =>
		call<T>(path.replace(/^\//, ""), options.body ?? {}),
};
