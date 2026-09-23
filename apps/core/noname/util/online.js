const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const FORBIDDEN_INVITE_KEYS = new Set(["password", "token", "recovery", "recoveryToken", "credential"]);

function websocketProtocol(protocol) {
	return protocol === "https:" ? "wss:" : "ws:";
}

/** Normalize a user-entered HTTP/WebSocket endpoint to a WebSocket URL. */
export function normalizeOnlineServer(input, options = {}) {
	if (typeof input !== "string" || !input.trim()) throw new TypeError("联机地址不能为空");
	const value = input.trim();
	const pageProtocol = options.pageProtocol === "http:" ? "http:" : "https:";
	const assumedProtocol = options.preferSecure === false || pageProtocol === "http:" ? "ws:" : "wss:";
	const candidate = /^[a-z][a-z\d+.-]*:/i.test(value) ? value : `${assumedProtocol}//${value}`;
	const url = new URL(candidate);

	if (url.protocol === "http:" || url.protocol === "https:") url.protocol = websocketProtocol(url.protocol);
	if (url.protocol !== "ws:" && url.protocol !== "wss:") throw new TypeError("联机地址必须使用 HTTP(S) 或 WebSocket 协议");
	url.username = "";
	url.password = "";
	url.hash = "";
	if (url.pathname === "/") url.pathname = options.defaultPath ?? "/ws";
	return url.href;
}

/** Resolve the first-party default without hard-coding a deployment domain. */
export function defaultOnlineServer(locationLike = globalThis.location, configuredSiteUrl = globalThis.nonameDefaultOnlineServer) {
	if (typeof configuredSiteUrl === "string" && configuredSiteUrl.trim()) {
		return normalizeOnlineServer(configuredSiteUrl, { pageProtocol: locationLike?.protocol });
	}
	if (!locationLike?.origin || !/^https?:$/.test(locationLike.protocol)) return "wss://localhost/ws";
	return normalizeOnlineServer(locationLike.origin, { pageProtocol: locationLike.protocol });
}

/** Generate an HTTPS invitation. Passwords and recovery credentials are never accepted. */
export function createOnlineInvite(siteUrl, roomId, protocol = 1) {
	if (!ROOM_ID_PATTERN.test(String(roomId))) throw new TypeError("房间号格式无效");
	const url = new URL(siteUrl);
	if (url.protocol !== "https:" && url.protocol !== "http:") throw new TypeError("邀请入口必须是 HTTP(S) 地址");
	url.username = "";
	url.password = "";
	url.pathname = "/";
	url.search = "";
	url.hash = "";
	url.searchParams.set("join", String(roomId));
	url.searchParams.set("protocol", String(protocol));
	return url.href;
}

/** Parse a modern HTTPS invite, rejecting links that try to carry secrets. */
export function parseOnlineInvite(value) {
	if (typeof value !== "string" || !value.trim()) return null;
	let url;
	try {
		url = new URL(value.trim());
	} catch {
		return null;
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") return null;
	for (const key of url.searchParams.keys()) {
		if (FORBIDDEN_INVITE_KEYS.has(key)) return null;
	}
	const roomId = url.searchParams.get("join");
	if (!roomId || !ROOM_ID_PATTERN.test(roomId)) return null;
	const protocol = Number(url.searchParams.get("protocol") ?? "1");
	if (!Number.isSafeInteger(protocol) || protocol < 1) return null;
	return {
		inviteUrl: url.href,
		siteUrl: url.origin,
		serverUrl: normalizeOnlineServer(url.origin, { pageProtocol: url.protocol }),
		roomId,
		protocol,
		requiresPassword: true,
	};
}

/** Parse the one-release legacy clipboard invitation format. */
export function parseLegacyOnlineInvite(value) {
	if (typeof value !== "string") return null;
	const room = value.match(/邀请你加入([A-Za-z0-9_-]{1,64})房间/);
	const server = value.match(/^联机地址:(.+)$/m);
	if (!room || !server) return null;
	try {
		return { roomId: room[1], serverUrl: normalizeOnlineServer(server[1]) };
	} catch {
		return null;
	}
}

