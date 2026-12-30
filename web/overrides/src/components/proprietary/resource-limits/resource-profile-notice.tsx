export const ResourceProfileNotice = (_: { id: string; type: string }) => null;

type Profile = {
	resourceLimitsOverride?: boolean;
	canOverride?: boolean;
	limits?: Partial<
		Record<
			"memoryLimit" | "memoryReservation" | "cpuLimit" | "cpuReservation",
			string
		>
	>;
};

export const useResourceProfile = (
	_id: string,
	_type: string,
): { data?: Profile } => ({});
