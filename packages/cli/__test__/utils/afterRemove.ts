import { Effect, FileSystem, Layer } from "effect";

/** The `FileSystem` below it, running `act` once, right after the first `remove` of `target`. */
export const afterRemove = (
	target: string,
	act: () => Promise<void>,
): { readonly layer: Layer.Layer<FileSystem.FileSystem, never, FileSystem.FileSystem>; readonly ran: () => number } => {
	let ran = 0;
	const layer = Layer.effect(
		FileSystem.FileSystem,
		Effect.map(FileSystem.FileSystem, (fs) => {
			const remove: typeof fs.remove = (path, options) =>
				Effect.tap(fs.remove(path, options), () => {
					if (path !== target || ran > 0) return Effect.void;
					ran += 1;
					return Effect.promise(act);
				});
			return { ...fs, remove };
		}),
	);
	return { layer, ran: () => ran };
};
