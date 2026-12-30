// Flags only appear on the cloud billing page, which OpenDeploy never shows.
export type FlagComponent = () => null;
const none: FlagComponent = () => null;
export { none as AU, none as CA, none as DE, none as GB, none as IN, none as NL, none as SG, none as US };
