const MB = 1024 ** 2;
const SMALLEST = MB;
const LARGEST = 8 * MB;
/** A piece should take about this many seconds. */
const GOOD_TIME = 4;
const WAITS = [1, 2, 4, 8, 15];
/** What the server keeps. Anything larger goes there in one request. */
const MOST = 10 * 1024 * MB;

interface Answer {
	status: number;
	text: string;
}

const post = (
	url: string,
	body: Blob | null,
	headers: Record<string, string>,
	onProgress: (sent: number) => void,
) =>
	new Promise<Answer>((resolve) => {
		const request = new XMLHttpRequest();
		request.open("POST", url);
		for (const [name, value] of Object.entries(headers)) {
			request.setRequestHeader(name, value);
		}
		request.upload.onprogress = ({ loaded }) => onProgress(loaded);
		request.onload = () =>
			resolve({ status: request.status, text: request.responseText });
		request.onerror = () => resolve({ status: 0, text: "" });
		request.send(body);
	});

/** A lost connection, or a server in between that gave up. */
const isPassing = (status: number) =>
	status === 0 || status === 408 || status === 499 || status >= 500;

const problem = ({ status, text }: Answer) => {
	try {
		const answer = JSON.parse(text);
		const message =
			answer.message ?? answer.error?.json?.message ?? answer.error?.message;
		if (message) return new Error(message);
	} catch {}
	return new Error(
		status === 0
			? "The upload was interrupted"
			: `The upload failed (${status})`,
	);
};

/**
 * Sends one large request as many small ones, because servers in between end a request that takes
 * long. A piece that is lost is sent again.
 */
const deliver = async (
	url: string,
	body: Blob,
	type: string,
	onProgress: (sent: number) => void,
): Promise<Answer> => {
	const whole = body.size <= SMALLEST || body.size > MOST;
	let id = "new";
	let size = SMALLEST;
	let failed = 0;
	for (let at = 0; !whole && at < body.size; ) {
		const began = performance.now();
		const piece = body.slice(at, at + size);
		const answer = await post(
			url,
			piece,
			{
				"Content-Type": type,
				"x-upload": id,
				"x-upload-at": `${at}`,
				"x-upload-size": `${body.size}`,
			},
			(sent) => onProgress(at + Math.min(sent, piece.size)),
		);
		if (answer.status === 200) {
			const { upload, received } = JSON.parse(answer.text);
			const speed = piece.size / ((performance.now() - began) / 1000);
			size = Math.min(LARGEST, Math.max(SMALLEST, speed * GOOD_TIME));
			id = upload;
			at = received;
			failed = 0;
			continue;
		}
		const wait = WAITS[failed++];
		if (!isPassing(answer.status) || !wait) return answer;
		size = SMALLEST;
		await new Promise((done) => setTimeout(done, wait * 1000));
	}
	const headers: Record<string, string> = { "Content-Type": type };
	if (!whole) headers["x-upload"] = id;
	return post(
		url,
		whole ? body : null,
		headers,
		whole ? onProgress : () => {},
	);
};

export const sendInPieces = async (
	url: string,
	body: Blob,
	type: string,
	onProgress: (sent: number) => void,
) => {
	const answer = await deliver(url, body, type, onProgress);
	if (answer.status < 200 || answer.status > 299) throw problem(answer);
	return answer.text;
};

/** For a form with a file that something else would send with `fetch`. */
export const fetchInPieces: typeof fetch = async (to, init) => {
	if (!(init?.body instanceof FormData)) return fetch(to, init);
	const form = new Response(init.body);
	const type = form.headers.get("content-type") ?? "";
	const url = to instanceof Request ? to.url : String(to);
	const answer = await deliver(url, await form.blob(), type, () => {});
	if (answer.status === 0) throw problem(answer);
	return new Response(answer.text, {
		status: answer.status,
		headers: { "Content-Type": "application/json" },
	});
};
