import { Effect } from "effect";

/** Sets `env` on `process.env` for the scope and puts the earlier values back when it closes. */
export const scopedEnv = (env: Record<string, string>) =>
	Effect.acquireRelease(
		Effect.sync(() => {
			const saved = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
			Object.assign(process.env, env);
			return saved;
		}),
		(saved) =>
			Effect.sync(() => {
				for (const [key, value] of Object.entries(saved)) {
					if (value === undefined) delete process.env[key];
					else process.env[key] = value;
				}
			}),
	);
