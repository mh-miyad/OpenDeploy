import { Link } from "@tanstack/react-router";
import type React from "react";
import { cn } from "~/lib/utils";
import { useWhitelabelingPublic } from "~/utils/hooks/use-whitelabeling";
import { GithubIcon } from "~/components/icons/data-tools-icons";
import { Credit } from "~/components/shared/credit";
import { Logo } from "~/components/shared/logo";
import { FlickeringDots } from "~/components/layouts/flickering-dots";
import { HangingTitle } from "~/components/layouts/hanging-sign";

interface Props {
	title: React.ReactNode;
	description?: React.ReactNode;
	footer?: React.ReactNode;
	children?: React.ReactNode;
}

const SOCIAL_LINKS = [
	{
		label: "GitHub",
		href: "https://github.com/mh-miyad/OpenDeploy",
		icon: <GithubIcon className="size-4" />,
	},
];

const Brand = ({
	className,
	stacked,
}: {
	className?: string;
	stacked?: boolean;
}) => {
	const { config: whitelabeling } = useWhitelabelingPublic();

	return (
		<Link
			to="/"
			className={cn(
				"flex w-max max-w-full items-center text-foreground",
				stacked ? "flex-col gap-3" : "gap-3",
				className,
			)}
		>
			<Logo
				className={cn(
					"flex-none",
					stacked ? "size-18 sm:size-21.5" : "size-14.5 lg:size-16",
				)}
				logoUrl={
					whitelabeling?.loginLogoUrl || whitelabeling?.logoUrl || undefined
				}
				logoLightUrl={
					whitelabeling?.loginLogoLightUrl ||
					whitelabeling?.logoLightUrl ||
					undefined
				}
			/>
			<span
				className={cn(
					"max-w-full truncate font-semibold tracking-[-0.02em]",
					stacked ? "text-xl" : "text-2xl",
				)}
			>
				{whitelabeling?.appName || "OpenDeploy"}
			</span>
		</Link>
	);
};

const WallBlock = ({ className }: { className: string }) => (
	<div
		aria-hidden
		className={cn("flex-none rounded-xl bg-foreground/[0.04]", className)}
	/>
);

const WallColumn = ({ blocks }: { blocks: string[] }) => (
	<div className="flex flex-col justify-center gap-4">
		{blocks.map((height, index) => (
			// biome-ignore lint/suspicious/noArrayIndexKey: a fixed decoration
			<WallBlock key={index} className={height} />
		))}
	</div>
);

const BrandPanel = () => {
	const { config } = useWhitelabelingPublic();

	return (
		<aside className="sticky top-0 hidden h-svh p-8 pr-0 md:block">
			<div className="app-sheet @container flex size-full flex-col overflow-hidden">
				<Brand className="mx-auto max-w-[calc(100%-4rem)] flex-none pt-8" />
				<div className="auth-wall min-h-0 flex-1">
					<WallColumn blocks={["h-60", "h-44", "h-52", "h-60"]} />
					<div className="flex min-w-0 flex-col justify-center gap-4">
						<WallBlock className="h-44" />
						<WallBlock className="h-44" />
						<div className="app-sheet flex flex-none flex-col gap-3 p-6">
							<p className="text-[17px] leading-tight font-semibold @min-[24.5rem]:text-[20.5px] tracking-[-0.02em] text-balance break-words">
								{config?.loginHeading || "Deploy on servers you own."}
							</p>
							<p className="text-sm leading-relaxed break-words text-muted-foreground">
								{config?.loginDescription ||
									config?.appDescription ||
									"Apps, databases and Docker Compose, managed from one place."}
							</p>
						</div>
						<WallBlock className="h-44" />
						<WallBlock className="h-44" />
					</div>
					<WallColumn blocks={["h-52", "h-60", "h-44", "h-60"]} />
				</div>
			</div>
		</aside>
	);
};

export const OnboardingLayout = ({
	title,
	description,
	footer,
	children,
}: Props) => (
	<div className="grid min-h-svh w-full grid-cols-1 bg-sidebar text-foreground md:grid-cols-2 lg:grid-cols-3">
		<BrandPanel />
		<div className="relative flex min-w-0 flex-col lg:col-span-2">
			<div
				aria-hidden
				className="pointer-events-none absolute inset-0 hidden dark:block bg-[radial-gradient(50%_80%_at_50%_-10%,color-mix(in_srgb,var(--foreground)_8%,transparent),transparent)]"
			/>
			<FlickeringDots className="auth-dots absolute inset-0 size-full" />
			<main className="relative flex flex-1 flex-col items-center justify-center px-6 py-10">
				<div className="auth-card normal-nums flex w-full max-w-sm flex-col gap-6">
					<Brand stacked className="mx-auto mb-2 md:hidden" />
					<div className="flex flex-col gap-6 max-md:app-sheet max-md:px-5 max-md:pt-7 max-md:pb-6">
						<div className="flex flex-col gap-3 text-center">
							<HangingTitle>{title}</HangingTitle>
							{description && (
								<p className="text-sm text-balance text-muted-foreground">
									{description}
								</p>
							)}
						</div>
						{children}
					</div>
					{footer && (
						<div className="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 text-[13px] text-muted-foreground [&_a]:text-foreground [&_a]:hover:underline [&_button]:text-foreground [&_button]:hover:underline">
							{footer}
						</div>
					)}
					<Credit className="justify-center text-xs text-muted-foreground" />
				</div>
			</main>
			<footer className="relative mx-auto flex h-14 w-62 flex-none items-center justify-center gap-3 text-muted-foreground/70">
				<svg
					aria-hidden
					viewBox="0 0 248 56"
					className="absolute inset-0 size-full fill-card stroke-border"
				>
					<path d="M0 56 Q14 56 14 42 V14.5 Q14 .5 28 .5 H220 Q234 .5 234 14.5 V42 Q234 56 248 56" />
				</svg>
				{SOCIAL_LINKS.map((link) => (
					<a
						key={link.label}
						href={link.href}
						aria-label={link.label}
						target="_blank"
						rel="noreferrer"
						className="relative flex h-8 w-14 items-center justify-center rounded-md border border-border transition-colors hover:bg-foreground/[0.06] hover:text-muted-foreground"
					>
						{link.icon}
					</a>
				))}
			</footer>
		</div>
	</div>
);

export const AuthError = ({ children }: { children: React.ReactNode }) => (
	<div className="app-error">{children}</div>
);

export const AuthDivider = () => (
	<div className="flex items-center gap-3 text-xs text-muted-foreground/70">
		<div className="h-px flex-1 bg-border" />
		OR
		<div className="h-px flex-1 bg-border" />
	</div>
);
