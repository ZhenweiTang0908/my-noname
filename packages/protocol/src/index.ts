export const PROTOCOL_CURRENT = 1;
export const PROTOCOL_MIN_SUPPORTED = 1;
export const PROTOCOL_MAX_SUPPORTED = 1;

export const DEFAULT_LIMITS = Object.freeze({
	maxMessageBytes: 256 * 1024,
	maxConnectionsPerIp: 20,
	maxRooms: 100,
	maxPlayersPerRoom: 12,
	maxObserversPerRoom: 20,
	messageRateWindowMs: 10_000,
	maxMessagesPerWindow: 100,
	maxJoinAttemptsPerWindow: 120,
	maxJoinFailuresPerWindow: 20,
});

export type ClientPlatform = "web" | "windows" | "macos-x64" | "macos-arm64" | "linux" | "unknown";

export interface ProtocolRange {
	current: number;
	min: number;
	max: number;
}

export interface ContentVersion {
	version: string;
	buildHash: string;
	extensionsEnabled: boolean;
}

export interface ClientHelloPayload {
	protocol: ProtocolRange;
	platform: ClientPlatform;
	content: ContentVersion;
}

export interface ClientEnvelope<T = unknown> {
	type: string;
	requestId?: string;
	payload: T;
}

export interface ServerErrorPayload {
	code:
		| "invalid_message"
		| "handshake_required"
		| "protocol_mismatch"
		| "rate_limited"
		| "capacity_exceeded"
		| "room_not_found"
		| "room_conflict"
		| "room_closed"
		| "authentication_failed"
		| "permission_denied"
		| "invalid_state"
		| "internal_error";
	message: string;
	retryable: boolean;
	details?: Record<string, unknown>;
}

export interface ServerWelcomePayload {
	connectionId: string;
	protocol: ProtocolRange;
	legacy: false;
}

export interface ParsedEnvelope {
	envelope?: ClientEnvelope;
	error?: ServerErrorPayload;
}

export const SERVER_PROTOCOL: ProtocolRange = Object.freeze({
	current: PROTOCOL_CURRENT,
	min: PROTOCOL_MIN_SUPPORTED,
	max: PROTOCOL_MAX_SUPPORTED,
});

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
	return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isIntegerInRange = (value: unknown, min: number, max: number): value is number => {
	return Number.isInteger(value) && Number(value) >= min && Number(value) <= max;
};

export function rangesOverlap(left: ProtocolRange, right: ProtocolRange): boolean {
	return left.min <= right.max && right.min <= left.max;
}

export function parseClientEnvelope(value: unknown): ParsedEnvelope {
	if (!isPlainObject(value) || typeof value.type !== "string" || value.type.length === 0 || value.type.length > 64) {
		return { error: protocolError("invalid_message", "Message envelope is invalid") };
	}
	if (value.requestId !== undefined && (typeof value.requestId !== "string" || value.requestId.length > 128)) {
		return { error: protocolError("invalid_message", "Request id is invalid") };
	}
	if (!("payload" in value)) {
		return { error: protocolError("invalid_message", "Message payload is required") };
	}
	return {
		envelope: {
			type: value.type,
			requestId: value.requestId,
			payload: value.payload,
		},
	};
}

export function parseClientHello(payload: unknown): { value?: ClientHelloPayload; error?: ServerErrorPayload } {
	if (!isPlainObject(payload) || !isPlainObject(payload.protocol) || !isPlainObject(payload.content)) {
		return { error: protocolError("invalid_message", "Handshake payload is invalid") };
	}
	const protocol = payload.protocol;
	if (
		!isIntegerInRange(protocol.current, 1, 1_000_000) ||
		!isIntegerInRange(protocol.min, 1, 1_000_000) ||
		!isIntegerInRange(protocol.max, 1, 1_000_000) ||
		Number(protocol.min) > Number(protocol.current) ||
		Number(protocol.current) > Number(protocol.max)
	) {
		return { error: protocolError("invalid_message", "Protocol range is invalid") };
	}
	const allowedPlatforms: ClientPlatform[] = ["web", "windows", "macos-x64", "macos-arm64", "linux", "unknown"];
	if (typeof payload.platform !== "string" || !allowedPlatforms.includes(payload.platform as ClientPlatform)) {
		return { error: protocolError("invalid_message", "Client platform is invalid") };
	}
	if (
		typeof payload.content.version !== "string" ||
		payload.content.version.length === 0 ||
		payload.content.version.length > 64 ||
		typeof payload.content.buildHash !== "string" ||
		payload.content.buildHash.length === 0 ||
		payload.content.buildHash.length > 128 ||
		typeof payload.content.extensionsEnabled !== "boolean"
	) {
		return { error: protocolError("invalid_message", "Content version is invalid") };
	}
	return {
		value: {
			protocol: {
				current: Number(protocol.current),
				min: Number(protocol.min),
				max: Number(protocol.max),
			},
			platform: payload.platform as ClientPlatform,
			content: {
				version: payload.content.version,
				buildHash: payload.content.buildHash,
				extensionsEnabled: payload.content.extensionsEnabled,
			},
		},
	};
}

export function protocolError(code: ServerErrorPayload["code"], message: string, retryable = false, details?: Record<string, unknown>): ServerErrorPayload {
	return { code, message, retryable, ...(details ? { details } : {}) };
}

export function serverEnvelope<T>(type: string, payload: T, requestId?: string): ClientEnvelope<T> {
	return { type, ...(requestId ? { requestId } : {}), payload };
}
