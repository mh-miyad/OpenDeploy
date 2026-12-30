import type { ReactNode } from "react";

interface LockedProps {
	title: string;
	description?: string;
	compact?: boolean;
}

export const EnterpriseFeatureLocked = ({ title, compact }: LockedProps) => (
	<div className={compact ? "py-3" : "rounded-lg border border-border p-6"}>
		<p className="text-sm font-medium">{title}</p>
		<p className="text-sm text-muted-foreground">
			OpenDeploy does not have this feature yet.
		</p>
	</div>
);

export const EnterpriseFeatureGate = ({
	lockedProps,
}: {
	lockedProps: LockedProps;
	children?: ReactNode;
}) => <EnterpriseFeatureLocked {...lockedProps} />;
