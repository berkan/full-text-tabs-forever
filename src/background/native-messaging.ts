import { z } from "zod";
import type { BackendAdapter } from "./backend-adapter";

const nativeRequestSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  sql: z.string(),
  params: z.array(z.any()).optional(),
});

type NativeRequest = z.infer<typeof nativeRequestSchema>;

type NativeResponse =
  | { id?: NativeRequest["id"]; ok: true; rows: any[]; fields?: string[] }
  | { id?: NativeRequest["id"]; ok: false; error: string };

function stripSqlComments(sql: string) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/^\s*--.*$/gm, " ")
    .trim();
}

function isReadOnlySql(sql: string) {
  const cleaned = stripSqlComments(sql);
  const statements = cleaned
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

  if (!statements.length) return false;

  return statements.every((statement) => /^(select|with)\b/i.test(statement));
}

export class NativeMessagingBridge {
  private port: chrome.runtime.Port | null = null;

  constructor(
    private options: {
      adapter: BackendAdapter;
      hostName?: string;
    }
  ) {
    this.connect();
  }

  private connect() {
    try {
      this.port = chrome.runtime.connectNative(this.options.hostName ?? "com.fttf.sql");
      this.port.onMessage.addListener((message) => this.onMessage(message));
      this.port.onDisconnect.addListener(() => {
        console.warn("Native messaging port disconnected");
        this.port = null;
      });
      console.info("Connected to native host", this.port.name);
    } catch (error) {
      console.warn("Unable to connect to native host", error);
      this.port = null;
    }
  }

  private async onMessage(rawMessage: unknown) {
    if (!this.port) return;

    const parsed = nativeRequestSchema.safeParse(rawMessage);
    if (!parsed.success) {
      this.post({ ok: false, error: "Invalid request payload" }, undefined);
      return;
    }

    const payload = parsed.data;
    const requestId = payload.id;

    if (!isReadOnlySql(payload.sql)) {
      this.post({ id: requestId, ok: false, error: "Only SELECT or WITH queries are allowed" });
      return;
    }

    try {
      await this.options.adapter.backend.waitForReady();
      const result = await this.options.adapter.backend.db!.query(
        payload.sql,
        payload.params ?? []
      );

      this.post(
        {
          id: requestId,
          ok: true,
          rows: result.rows,
          fields: result.fields?.map((field) => field.name),
        },
        payload.id
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.post({ id: requestId, ok: false, error: message }, payload.id);
    }
  }

  private post(response: NativeResponse, _requestId?: NativeRequest["id"]) {
    if (!this.port) return;
    try {
      this.port.postMessage(response);
    } catch (error) {
      console.error("Failed to send native response", error);
    }
  }
}
