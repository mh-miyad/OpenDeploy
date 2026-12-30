import {
	SETTINGS_GROUPS as ALL_GROUPS,
	SETTINGS_SECTION_META as ALL_SECTIONS,
} from "../../../../../upstream/src/components/dashboard/settings/section-meta";

// Dokploy sells these. OpenDeploy has no cloud and no licenses, so there is nothing to show.
const PAID = ["Billing", "Enterprise"];

export const SETTINGS_GROUPS = ALL_GROUPS.filter(
	(group) => !PAID.includes(group),
);

export const SETTINGS_SECTION_META = ALL_SECTIONS.filter(
	(section) => !PAID.includes(section.group),
);
