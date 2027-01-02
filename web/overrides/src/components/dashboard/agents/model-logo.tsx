import { cn } from "~/lib/utils";

const files: Record<string, string> = import.meta.glob("./logos/*", {
	eager: true,
	query: "?url",
	import: "default",
});

const logo = (name: string) =>
	Object.entries(files).find(([path]) =>
		path.startsWith(`./logos/${name}.`),
	)?.[1];

const MAKERS: [name: RegExp, logo: string][] = [
	[/gemma/, "gemma"],
	[/qwen|qwq/, "qwen"],
	[/deepseek/, "deepseek"],
	[/llama/, "meta"],
	[/mi[sn]i?stral|mixtral|magistral|devstral/, "mistral"],
	[/\bphi/, "microsoft"],
	[/nemotron|nvidia/, "nvidia"],
	[/gpt[ _-]?oss/, "openai"],
	[/granite/, "ibm"],
	[/\blfm/, "liquid"],
	[/\bglm/, "zai"],
	[/kimi/, "kimi"],
	[/minimax/, "minimax"],
	[/\baya|command[ _-]?[ar]\b/, "cohere"],
	[/bonsai/, "prism"],
	[/olmo/, "ai2"],
	[/\bmimo/, "mimo"],
];

/** The maker named first counts: "DeepSeek R1 Distill Qwen" is from DeepSeek. */
const makerOf = (model: string) => {
	const name = model.toLowerCase().replace(/^(.*\/|ollama:)/, "");
	return MAKERS.map(([pattern, maker]) => ({ at: name.search(pattern), maker }))
		.filter(({ at }) => at >= 0)
		.sort((a, b) => a.at - b.at)[0]?.maker;
};

export const ModelLogo = ({
	model,
	className,
}: {
	model: string;
	className?: string;
}) => (
	<span
		className={cn(
			"flex size-10 flex-none items-center justify-center overflow-hidden rounded-xl bg-white shadow-xs",
			className,
		)}
	>
		<img
			src={logo(
				makerOf(model) ??
					(model.startsWith("ollama:") ? "ollama" : "huggingface"),
			)}
			alt=""
			className="size-6 object-contain"
		/>
	</span>
);
