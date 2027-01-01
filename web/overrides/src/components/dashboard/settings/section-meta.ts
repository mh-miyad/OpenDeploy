import {
	SETTINGS_GROUPS as ALL_GROUPS,
	SETTINGS_SECTION_META as ALL_SECTIONS,
} from "../../../../../upstream/src/components/dashboard/settings/section-meta";

// Dokploy sells these. Here every feature is free, so only the page for company licenses stays.
const PAID = ["Billing", "Enterprise"];

export const SETTINGS_GROUPS = ALL_GROUPS.filter(
	(group) => !PAID.includes(group),
);

export const SETTINGS_SECTION_META = ALL_SECTIONS.map((section) =>
	section.key === "license"
		? {
				...section,
				group: "Instance" as const,
				description: "The license of OpenDeploy, and the key of your company.",
			}
		: section,
).filter((section) => !PAID.includes(section.group));
