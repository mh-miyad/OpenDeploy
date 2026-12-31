import cronstrue from "cronstrue";

/** `0 3 * * *` as "At 03:00 AM". A text that is no cron expression stays as it is. */
export const cronInWords = (expression?: string | null) => {
	if (!expression) return "";
	try {
		return cronstrue.toString(expression, { verbose: false });
	} catch {
		return expression;
	}
};
