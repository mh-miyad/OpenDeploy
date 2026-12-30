// OpenDeploy sends no product analytics. Calls from the shared interface end here.
const posthog = {
	__loaded: false,
	init: () => {},
	identify: () => {},
	group: () => {},
	capture: () => {},
	reset: () => {},
	startSessionRecording: () => {},
	stopSessionRecording: () => {},
	get_session_id: () => "",
};
export default posthog;
