import type { ProfileApi, ProfileModule } from "@okfit/core";
import { projectCheck } from "./project.js";
import { publicationsCheck } from "./publications.js";

/**
 * The `software-project` profile's code module: the two checks its manifest declares, built with the values of the
 * running okfit like any other profile's. The loader matches them to the manifest (ids, codes, scope, kind, requires).
 *
 * @public
 */
const register = (api: ProfileApi): ProfileModule => ({
	checks: [projectCheck(api), publicationsCheck(api)],
});

export default register;
