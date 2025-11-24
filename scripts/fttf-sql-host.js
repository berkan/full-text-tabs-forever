#!/usr/bin/env node
import net from "node:net";
import { randomUUID } from "node:crypto";

const PORT = Number(process.env.FTTF_SQL_PORT || 7345);
const HOST = process.env.FTTF_SQL_HOST || "127.0.0.1";

const pending = new Map();
let buffer = Buffer.alloc(0);

function encodeNativeMessage(message) {
  const payload = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length, 0);
  return Buffer.concat([header, payload]);
}

function readMessages(chunk, callback) {
  buffer = Buffer.concat([buffer, chunk]);

  while (buffer.length >= 4) {
    const length = buffer.readUInt32LE(0);
    if (buffer.length < 4 + length) break;

    const json = buffer.slice(4, 4 + length).toString("utf8");
    buffer = buffer.slice(4 + length);

    try {
      callback(JSON.parse(json));
    } catch (error) {
      console.error("Failed to parse message from extension", error);
    }
  }
}

function forwardResponse(message) {
  const { id } = message;
  if (!id || !pending.has(id)) {
    return;
  }

  const socket = pending.get(id);
  try {
    socket.write(`${JSON.stringify(message)}\n`);
  } finally {
    pending.delete(id);
    socket.end();
  }
}

function sendToExtension(message) {
  process.stdout.write(encodeNativeMessage(message));
}

function startTcpServer() {
  const server = net.createServer((socket) => {
    socket.setEncoding("utf8");
    let buffer = "";

    socket.on("data", (chunk) => {
      buffer += chunk.toString();
      const parts = buffer.split(/\n+/);
      buffer = parts.pop() ?? "";

      for (const part of parts) {
        if (!part.trim()) continue;
        try {
          const parsed = JSON.parse(part);
          if (typeof parsed.sql !== "string") {
            socket.write(JSON.stringify({ ok: false, error: "Missing SQL string" }) + "\n");
            socket.end();
            continue;
          }

          const id = randomUUID();
          pending.set(id, socket);
          sendToExtension({ ...parsed, id });
        } catch (error) {
          socket.write(
            JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }) +
              "\n"
          );
          socket.end();
        }
      }
    });
  });

  server.listen(PORT, HOST, () => {
    console.error(`FTTF SQL host listening on ${HOST}:${PORT}`);
  });

  server.on("error", (error) => {
    console.error("TCP server error", error);
  });
}

process.stdin.on("data", (chunk) => readMessages(chunk, forwardResponse));
process.stdin.on("end", () => process.exit(0));

startTcpServer();
