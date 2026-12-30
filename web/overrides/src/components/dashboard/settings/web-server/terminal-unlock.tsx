import { ShieldCheck } from "lucide-react";
import { useState } from "react";
import {
	InputOTP,
	InputOTPGroup,
	InputOTPSlot,
} from "~/components/ui/input-otp";

interface Props {
	serverId: string;
	onUnlocked: () => void;
}

export const TerminalUnlock = ({ serverId, onUnlocked }: Props) => {
	const [code, setCode] = useState("");
	const [error, setError] = useState("");
	const [isChecking, setIsChecking] = useState(false);

	const check = async (value: string) => {
		setIsChecking(true);
		setError("");
		try {
			const response = await fetch("/api/terminal/unlock", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ serverId, code: value }),
			});
			if (response.ok) return onUnlocked();
			const answer = await response.json().catch(() => null);
			setError(answer?.message ?? "The code could not be checked");
		} catch {
			setError("The server could not be reached");
		} finally {
			setIsChecking(false);
		}
		setCode("");
	};

	return (
		<div className="m-auto flex max-w-sm flex-col items-center gap-4 text-center">
			<ShieldCheck className="size-8 text-primary" />
			<div className="space-y-1">
				<p className="font-medium">Enter your authenticator code</p>
				<p className="text-sm text-muted-foreground">
					A terminal can do anything on this server, so each one opens with a new
					code.
				</p>
			</div>
			<InputOTP
				maxLength={6}
				autoFocus
				value={code}
				onChange={setCode}
				onComplete={check}
				disabled={isChecking}
				aria-label="Authenticator code"
				autoComplete="one-time-code"
			>
				<InputOTPGroup>
					{[0, 1, 2, 3, 4, 5].map((index) => (
						<InputOTPSlot key={index} index={index} className="size-11 text-lg" />
					))}
				</InputOTPGroup>
			</InputOTP>
			{error && (
				<p role="alert" className="text-sm text-destructive">
					{error}
				</p>
			)}
		</div>
	);
};
