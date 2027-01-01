import { type ComponentProps, useId } from "react";
import { cn } from "~/lib/utils";

const Star = () => {
	const id = useId();
	return (
		<svg viewBox="0 0 24 24" aria-hidden="true">
			<defs>
				<linearGradient id={id} x1="0.1" y1="0.1" x2="0.9" y2="0.9">
					<stop offset="0.12" stopColor="#ff3d5a" />
					<stop offset="0.32" stopColor="#ffd84a" />
					<stop offset="0.5" stopColor="#ffffff" />
					<stop offset="0.68" stopColor="#a9c8ff" />
					<stop offset="0.9" stopColor="#3b5bff" />
				</linearGradient>
			</defs>
			<path
				fill={`url(#${id})`}
				d="M12 0c.7 7.6 4.4 11.3 12 12-7.6.7-11.3 4.4-12 12-.7-7.6-4.4-11.3-12-12 7.6-.7 11.3-4.4 12-12Z"
			/>
		</svg>
	);
};

export const GlassOrb = ({ className }: { className?: string }) => (
	<span className={cn("glass-orb", className)}>
		<Star />
	</span>
);

export const GlassButton = ({
	className,
	children,
	...props
}: ComponentProps<"button">) => (
	<button type="button" className={cn("glass-button", className)} {...props}>
		<GlassOrb />
		{children}
	</button>
);
