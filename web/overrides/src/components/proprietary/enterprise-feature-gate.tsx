import type { ReactNode } from "react";

interface LockedProps {
	title: string;
	description?: string;
	compact?: boolean;
}

// There is nothing to buy, so no place offers an upgrade.
export const EnterpriseFeatureLocked = (_: LockedProps) => null;

export const EnterpriseFeatureGate = (_: {
	lockedProps: LockedProps;
	children?: ReactNode;
}) => null;
