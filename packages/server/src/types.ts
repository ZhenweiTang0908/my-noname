export interface ServerOptions {
	port?: number;
	host?: string;
	maxMessageBytes?: number;
	maxConnectionsPerIp?: number;
	maxRooms?: number;
	maxPlayersPerRoom?: number;
	maxObserversPerRoom?: number;
	maxJoinAttemptsPerWindow?: number;
	maxJoinFailuresPerWindow?: number;
	messageRateWindowMs?: number;
	maxMessagesPerWindow?: number;
	logger?: ServerLogger;
}

export interface ServerLogEntry {
	time: string;
	level: "info" | "warn" | "error";
	event: string;
	connectionId?: string;
	roomId?: string;
	code?: string;
	message?: string;
}

export type ServerLogger = (entry: ServerLogEntry) => void;

export interface ServerInstance {
	start(): Promise<void>;
	stop(): Promise<void>;
	address(): { host: string; port: number } | undefined;
}
