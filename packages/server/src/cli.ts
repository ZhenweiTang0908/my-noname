#!/usr/bin/env node

import { createServer } from "./server/createServer";

function readPort(): number {
	const portArgIndex = process.argv.findIndex(arg => arg === "--port" || arg === "-p");
	const rawPort = portArgIndex === -1 ? process.env.PORT : process.argv[portArgIndex + 1];
	const port = Number(rawPort ?? 8082);

	if (!Number.isInteger(port) || port < 0 || port > 65535) {
		throw new Error(`Invalid port: ${rawPort}`);
	}

	return port;
}

const port = readPort();

function readPositiveInteger(name: string): number | undefined {
	const raw = process.env[name];
	if (raw === undefined) return undefined;
	const value = Number(raw);
	if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`Invalid ${name}: ${raw}`);
	return value;
}

const server = createServer({
	port,
	host: process.env.HOST,
	maxMessageBytes: readPositiveInteger("MAX_MESSAGE_BYTES"),
	maxConnectionsPerIp: readPositiveInteger("MAX_CONNECTIONS_PER_IP"),
	maxRooms: readPositiveInteger("MAX_ROOMS"),
	maxPlayersPerRoom: readPositiveInteger("MAX_PLAYERS_PER_ROOM"),
	maxObserversPerRoom: readPositiveInteger("MAX_OBSERVERS_PER_ROOM"),
	maxJoinAttemptsPerWindow: readPositiveInteger("MAX_JOIN_ATTEMPTS_PER_WINDOW"),
	maxJoinFailuresPerWindow: readPositiveInteger("MAX_JOIN_FAILURES_PER_WINDOW"),
	messageRateWindowMs: readPositiveInteger("MESSAGE_RATE_WINDOW_MS"),
	maxMessagesPerWindow: readPositiveInteger("MAX_MESSAGES_PER_WINDOW"),
});

const stop = async () => {
	await server.stop();
	process.exit(0);
};

process.on("SIGINT", stop);
process.on("SIGTERM", stop);

async function main() {
	await server.start();
	const address = server.address();
	console.log(`Server listening on ${address?.host ?? "unknown"}:${address?.port ?? port}`);
}

main().catch(error => {
	console.error(error);
	process.exit(1);
});
