import { useTheme } from "next-themes";
import { cn } from "~/lib/utils";

interface Props {
	className?: string;
	logoUrl?: string;
	logoLightUrl?: string;
}

export const Logo = ({
	className = "size-14",
	logoUrl,
	logoLightUrl,
}: Props) => {
	const { resolvedTheme, forcedTheme } = useTheme();
	const light = (forcedTheme ?? resolvedTheme) === "light";
	const src = light && logoLightUrl ? logoLightUrl : logoUrl;

	if (src) {
		return (
			<img
				src={src}
				alt="Organization Logo"
				className={cn(className, "object-contain rounded-sm")}
			/>
		);
	}

	return (
		<svg
			xmlns="http://www.w3.org/2000/svg"
			viewBox="0 0 32 32"
			fill="none"
			strokeWidth="4"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden
			className={cn("stroke-primary", className)}
		>
			<path d="M16 4.5A12 12 0 1 0 27.5 16M15.5 16.5 27 5M19.5 4H28v8.5" />
		</svg>
	);
};
