import { SquareTerminal } from "lucide-react";
import type React from "react";
import { lazy, Suspense, useEffect, useState } from "react";
import { TerminalUnlock } from "~/components/dashboard/settings/web-server/terminal-unlock";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import { DropdownMenuItem } from "~/components/ui/dropdown-menu";
import { api } from "~/utils/api";

const Terminal = lazy(() =>
	import("~/components/dashboard/settings/web-server/terminal").then((e) => ({
		default: e.Terminal,
	})),
);

interface Props {
	children?: React.ReactNode;
	serverId: string;
	asButton?: boolean;
	defaultOpen?: boolean;
}

/** The panel reaches its own server directly, so there is no SSH port or user to ask for. */
export const TerminalModal = ({
	children,
	serverId,
	asButton = false,
	defaultOpen = false,
}: Props) => {
	const [isOpen, setIsOpen] = useState(defaultOpen);
	const [isUnlocked, setIsUnlocked] = useState(false);
	const isLocal = serverId === "local";

	useEffect(() => {
		if (defaultOpen) setIsOpen(true);
	}, [defaultOpen]);

	const { data } = api.server.one.useQuery(
		{ serverId },
		{ enabled: isOpen && !!serverId && !isLocal },
	);
	const { data: access, error } = api.server.terminalAccess.useQuery(
		{ serverId },
		{ enabled: isOpen, staleTime: 0, refetchOnWindowFocus: false },
	);
	const name = isLocal ? "This server" : (data?.name ?? serverId);

	return (
		<Dialog
			open={isOpen}
			onOpenChange={(open) => {
				setIsOpen(open);
				setIsUnlocked(false);
			}}
		>
			{asButton ? (
				<DialogTrigger asChild>{children}</DialogTrigger>
			) : (
				<DropdownMenuItem
					className="w-full cursor-pointer"
					onSelect={(event) => {
						event.preventDefault();
						setIsOpen(true);
					}}
				>
					<SquareTerminal />
					{children}
				</DropdownMenuItem>
			)}
			<DialogContent
				className="sm:max-w-7xl"
				onEscapeKeyDown={(event) => event.preventDefault()}
			>
				<DialogHeader className="flex flex-col gap-1">
					<DialogTitle>Terminal ({name})</DialogTitle>
					<DialogDescription>
						Every command on this server, without an SSH key.
					</DialogDescription>
				</DialogHeader>
				<div className="flex h-[552px] max-h-[70dvh] flex-col gap-4">
					{error ? (
						<p className="m-auto text-sm text-destructive">{error.message}</p>
					) : !access ? null : access.needsCode && !isUnlocked ? (
						<TerminalUnlock
							serverId={serverId}
							onUnlocked={() => setIsUnlocked(true)}
						/>
					) : (
						<Suspense>
							<Terminal
								id="terminal"
								serverId={serverId}
								title={
									isLocal
										? "root@this-server"
										: `${data?.username ?? "root"}@${data?.ipAddress ?? serverId}`
								}
							/>
						</Suspense>
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
};
