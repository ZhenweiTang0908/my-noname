const VERSION = /^\d+(?:\.\d+){1,3}$/;

export function compareVersions(left, right) {
	if (!VERSION.test(left) || !VERSION.test(right)) throw new TypeError("Invalid semantic version");
	const a = left.split(".").map(Number);
	const b = right.split(".").map(Number);
	for (let index = 0; index < Math.max(a.length, b.length); index++) {
		const difference = (a[index] ?? 0) - (b[index] ?? 0);
		if (difference) return Math.sign(difference);
	}
	return 0;
}

export function parseReleaseManifest(value) {
	if (!value || typeof value !== "object" || !VERSION.test(value.version)) return null;
	const protocol = value.protocol;
	if (
		!protocol ||
		!Number.isSafeInteger(protocol.current) ||
		!Number.isSafeInteger(protocol.min) ||
		!Number.isSafeInteger(protocol.max) ||
		protocol.min > protocol.current ||
		protocol.current > protocol.max
	) {
		return null;
	}
	return { version: value.version, protocol: { current: protocol.current, min: protocol.min, max: protocol.max } };
}

export function startWebVersionCheck(options) {
	const intervalMs = options.intervalMs ?? 30 * 60 * 1000;
	let pendingVersion = null;
	let notifiedVersion = null;
	const check = async () => {
		try {
			const response = await fetch(options.manifestUrl, { cache: "no-store" });
			if (!response.ok) return;
			const manifest = parseReleaseManifest(await response.json());
			if (!manifest || compareVersions(manifest.version, options.currentVersion) <= 0) return;
			pendingVersion = manifest.version;
			if (!options.isInGame() && notifiedVersion !== pendingVersion) {
				notifiedVersion = pendingVersion;
				options.onAvailable(manifest);
			}
		} catch {
			// Version checks are advisory; network failures must not block game startup.
		}
	};
	const onFocus = () => {
		if (pendingVersion && !options.isInGame() && notifiedVersion !== pendingVersion) {
			notifiedVersion = pendingVersion;
			options.onAvailable({ version: pendingVersion });
		} else {
			void check();
		}
	};
	window.addEventListener("focus", onFocus);
	const timer = setInterval(() => void check(), intervalMs);
	void check();
	return () => {
		clearInterval(timer);
		window.removeEventListener("focus", onFocus);
	};
}

