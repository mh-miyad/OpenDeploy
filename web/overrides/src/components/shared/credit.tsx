import { cn } from "~/lib/utils";
import { api } from "~/utils/api";

export const WEBSITE = "https://opendeploy.xiomtech.net";
const SOURCE = "https://github.com/mh-miyad/OpenDeploy";

export interface CompanyLicense {
	company: string;
	servers: number | null;
	until: string;
	ended: boolean;
}

const LINK = "transition-colors hover:text-foreground hover:underline";

/** The credit that NOTICE asks every copy and every changed version to keep. */
export const Credit = ({ className }: { className?: string }) => (
	<p className={cn("flex flex-wrap gap-x-2.5", className)}>
		<a href={WEBSITE} target="_blank" rel="noreferrer" className={LINK}>
			OpenDeploy by XiomTech
		</a>
		<a href={SOURCE} target="_blank" rel="noreferrer" className={LINK}>
			Source code
		</a>
	</p>
);

/** In the menu, a company with a paid license sees its own name. */
export const MenuCredit = () => {
	const { data } = api.license.state.useQuery(undefined, {
		staleTime: 600_000,
	});
	const license = data as CompanyLicense | null | undefined;
	if (!license || license.ended) return <Credit />;
	return (
		<p
			title={`Licensed to ${license.company}`}
			className="min-w-0 truncate"
		>
			Licensed to {license.company}
		</p>
	);
};
