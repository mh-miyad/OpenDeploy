import { toast } from "sonner";

const RECENT_MS = 500;
let last = { reason: "", at: 0 };

/** Remembers why a request failed, for the message that the page shows about it. */
export const rememberReason = (reason: string) => {
	last = { reason, at: Date.now() };
};

// Many pages of Dokploy only say that something failed. The answer of the server tells why.
const show = toast.error;
toast.error = (title, options) => {
	const { reason, at } = last;
	last = { reason: "", at: 0 };
	const isKnown =
		!reason ||
		Date.now() - at > RECENT_MS ||
		Boolean(options?.description) ||
		typeof title !== "string" ||
		title.includes(reason);
	return show(
		title,
		isKnown ? options : { ...options, description: reason.slice(0, 600) },
	);
};
