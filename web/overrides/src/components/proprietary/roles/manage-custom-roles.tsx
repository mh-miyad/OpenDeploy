import { EnterpriseFeatureLocked } from "../enterprise-feature-gate";

export const ManageCustomRoles = () => (
	<EnterpriseFeatureLocked title="Custom roles" />
);

export const HandleCustomRole = (_: {
	onSuccess?: (role: string) => void | Promise<void>;
}) => null;
