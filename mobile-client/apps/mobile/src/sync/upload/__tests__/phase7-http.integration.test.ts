/** @jest-environment node */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { once } from "node:events";
import { promises as fs } from "node:fs";
import path from "node:path";
import { createApiClient, endpoints, type PhotoFusionUploadSession } from "@librephotos/api-client";
import { resumeUpload, type ChunkSender, type ChunkSource } from "../resumable";
import { z } from "zod";

const WORK = path.resolve(process.cwd(), "work/phase7/upload-http-fixture");
const TOKEN = "phase7-generated-loopback-token";
const sessionSchema=z.object({upload_id:z.string(),md5:z.string(),size:z.number().int().nonnegative(),offset:z.number().int().nonnegative(),chunk_bytes:z.number().int().positive(),bytes:z.string()});
const storeSchema=z.object({next:z.number().int().positive(),sessions:z.record(z.string(),sessionSchema)});
const beginSchema=z.object({md5:z.string(),size:z.number().int().nonnegative()});
const ackSchema=z.object({upload_id:z.string(),offset:z.number().int().nonnegative()});
type Session = z.infer<typeof sessionSchema>;
type Store = z.infer<typeof storeSchema>;
const readStore=(storePath:string)=>fs.readFile(storePath,"utf8").then(text=>storeSchema.parse(JSON.parse(text)));

function json(res: ServerResponse, status: number, value: unknown) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { "content-type": "application/json", "content-length": body.length });
  res.end(body);
}
async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    const value:unknown=chunk;
    if (!(value instanceof Uint8Array)) throw new Error("Unexpected HTTP body chunk");
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}
function multipart(body: Buffer, contentType: string): Record<string, Buffer> {
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType)?.[1] ?? /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType)?.[2];
  if (!boundary) throw new Error("multipart boundary missing");
  const marker = Buffer.from(`--${boundary}`);
  const fields: Record<string, Buffer> = {};
  let cursor = body.indexOf(marker);
  while (cursor >= 0) {
    cursor += marker.length;
    if (body.subarray(cursor, cursor + 2).equals(Buffer.from("--"))) break;
    if (body.subarray(cursor, cursor + 2).equals(Buffer.from("\r\n"))) cursor += 2;
    const headerEnd = body.indexOf(Buffer.from("\r\n\r\n"), cursor);
    if (headerEnd < 0) break;
    const headers = body.subarray(cursor, headerEnd).toString("utf8");
    const name = /content-disposition:[^\r\n]*\bname="([^"]+)"/i.exec(headers)?.[1];
    const dataStart = headerEnd + 4;
    const next = body.indexOf(marker, dataStart);
    if (next < 0) break;
    const dataEnd = next >= 2 && body.subarray(next - 2, next).equals(Buffer.from("\r\n")) ? next - 2 : next;
    if (name) fields[name] = body.subarray(dataStart, dataEnd);
    cursor = next;
  }
  return fields;
}
function sessionView(s: Session): PhotoFusionUploadSession {
  return {
    protocol: "photo-fusion-upload-v1",
    upload_id: s.upload_id,
    md5: s.md5,
    size: s.size,
    offset: s.offset,
    state: s.offset === s.size ? "done" : "uploading",
    chunk_bytes: s.chunk_bytes,
  };
}
async function startFixture(): Promise<{ server: Server; baseUrl: string; stop: () => Promise<void> }> {
  const storePath = path.join(WORK, "service-store.json");
  const store: Store = await readStore(storePath).catch(() => ({ next: 1, sessions: {} }));
  let saveTail = Promise.resolve();
  const save = () => {
    saveTail = saveTail.then(() => fs.writeFile(storePath, JSON.stringify(store)));
    return saveTail;
  };
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(res, 401, { detail: "unauthorized" });
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "POST" && url.pathname === "/api/fusion-upload-resume/") {
      const input = beginSchema.parse(JSON.parse((await readBody(req)).toString("utf8")));
      const found = Object.values(store.sessions).find(s => s.md5 === input.md5 && s.size === input.size);
      const session = found ?? (() => {
        const id = store.next.toString(16).padStart(32, "0");
        store.next += 1;
        const created: Session = { upload_id: id, md5: input.md5, size: input.size, offset: 0, chunk_bytes: 5, bytes: Buffer.alloc(input.size).toString("base64") };
        store.sessions[id] = created;
        return created;
      })();
      await save();
      return json(res, 200, sessionView(session));
    }
    const statusMatch = url.pathname.match(/^\/api\/fusion-upload-resume\/([a-f0-9]{32})\/$/);
    if (req.method === "GET" && statusMatch) {
      const session = store.sessions[statusMatch[1]];
      return session ? json(res, 200, sessionView(session)) : json(res, 404, { detail: "not found" });
    }
    if (req.method === "POST" && url.pathname === "/api/upload/") {
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(String(req.headers["content-range"] ?? ""));
      if (!range) return json(res, 400, { detail: "invalid Content-Range" });
      const fields = multipart(await readBody(req), String(req.headers["content-type"] ?? ""));
      const id = fields.upload_id?.toString("utf8");
      const offset = Number(fields.offset?.toString("utf8"));
      const user = fields.user?.toString("utf8");
      const session = id ? store.sessions[id] : undefined;
      const bytes = fields.file;
      if (!session || !bytes || user !== "73" || offset !== session.offset || offset !== Number(range[1]) || Number(range[3]) !== session.size || bytes.length !== Number(range[2]) - offset + 1)
        return json(res, 409, { detail: "upload identity or offset mismatch" });
      const destination = Buffer.from(session.bytes, "base64");
      bytes.copy(destination, offset);
      session.bytes = destination.toString("base64");
      session.offset += bytes.length;
      await save();
      return json(res, 200, { upload_id: session.upload_id, offset: session.offset });
    }
    return json(res, 404, { detail: "not found" });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("loopback fixture did not bind a TCP port");
  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`,
    stop: async () => { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); await saveTail; },
  };
}
function client(baseUrl: string) {
  return createApiClient({
    baseUrl,
    tokens: { getAccessToken: () => TOKEN, getRefreshToken: () => "phase7-generated-refresh", setAccessToken: () => {}, clearTokens: () => {} },
  });
}
function source(bytes: Buffer, label: string, afterChunk?: () => boolean): ChunkSource {
  return {
    read: async (offset, length) => {
      const uri = path.join(WORK, `${label}-${offset}.part`);
      await fs.writeFile(uri, bytes.subarray(offset, offset + length));
      return { uri, dispose: async () => { await fs.rm(uri, { force: true }); } };
    },
    unchanged: async () => afterChunk?.() ?? true,
  };
}
function sender(loseOnce?: { uploadId: string; lost: boolean }): ChunkSender {
  return async input => {
    const bytes = await fs.readFile(input.uri);
    const form = new FormData();
    form.append("file", new Blob([bytes]), path.basename(input.uri));
    form.append("upload_id", input.uploadId);
    form.append("offset", String(input.offset));
    form.append("user", "73");
    const response = await fetch(`${currentBase}/api/upload/`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-range": `bytes ${input.offset}-${input.offset + input.length - 1}/${input.size}`,
      },
      body: form,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = ackSchema.parse(await response.json());
    if (loseOnce && loseOnce.uploadId === input.uploadId && !loseOnce.lost) {
      loseOnce.lost = true;
      throw new Error("simulated response lost after server accepted bytes");
    }
    return payload;
  };
}
let currentBase = "";

describe("Phase 7 real HTTP upload/resume integration", () => {
  beforeAll(async () => { await fs.mkdir(WORK, { recursive: true }); });
  afterAll(async () => { await fs.rm(WORK, { recursive: true, force: true }); });

  it("resumes after lost acknowledgement and service restart, dedupes completed bytes and isolates concurrent/source-changed files", async () => {
    await fs.rm(WORK, { recursive: true, force: true });
    await fs.mkdir(WORK, { recursive: true });
    let fixture = await startFixture();
    currentBase = fixture.baseUrl;
    const firstClient = client(currentBase);
    const bytes = Buffer.from("phase7 generated upload: exact chunks survive a dropped acknowledgement and server restart");
    const md5 = "a".repeat(32);
    const session = await endpoints.beginPhotoFusionUpload(firstClient, { md5, size: bytes.length });
    const fault = { uploadId: session.upload_id, lost: false };
    await expect(resumeUpload({ client: firstClient, session, source: source(bytes, "first"), send: sender(fault) }))
      .rejects.toThrow("simulated response lost");
    const acceptedBeforeRestart = await readStore(path.join(WORK,"service-store.json"));
    expect(acceptedBeforeRestart.sessions[session.upload_id].offset).toBe(5);

    await fixture.stop();
    fixture = await startFixture();
    currentBase = fixture.baseUrl;
    const restartedClient = client(currentBase);
    const recovered = await endpoints.fetchPhotoFusionUpload(restartedClient, session.upload_id);
    expect(recovered.offset).toBe(5);
    await resumeUpload({ client: restartedClient, session: recovered, source: source(bytes, "first-restart"), send: sender() });
    expect(Buffer.from((await readStore(path.join(WORK,"service-store.json"))).sessions[session.upload_id].bytes, "base64")).toEqual(bytes);

    const duplicate = await endpoints.beginPhotoFusionUpload(restartedClient, { md5, size: bytes.length });
    expect(duplicate).toMatchObject({ upload_id: session.upload_id, state: "done", offset: bytes.length });
    const duplicateRead = jest.fn(source(bytes, "duplicate").read);
    await resumeUpload({ client: restartedClient, session: duplicate, source: { read: duplicateRead, unchanged: async () => true }, send: sender() });
    expect(duplicateRead).not.toHaveBeenCalled();

    const changedBytes = Buffer.from("different original bytes; checksum and size identity changed");
    const changedSession = await endpoints.beginPhotoFusionUpload(restartedClient, { md5: "b".repeat(32), size: changedBytes.length });
    await expect(resumeUpload({ client: restartedClient, session: changedSession, source: source(changedBytes, "changed", () => false), send: sender() }))
      .rejects.toThrow("Original changed during upload");
    expect(changedSession.upload_id).not.toBe(session.upload_id);

    const a = Buffer.from("concurrent alpha payload");
    const b = Buffer.from("concurrent bravo payload");
    const [sa, sb] = await Promise.all([
      endpoints.beginPhotoFusionUpload(restartedClient, { md5: "c".repeat(32), size: a.length }),
      endpoints.beginPhotoFusionUpload(restartedClient, { md5: "d".repeat(32), size: b.length }),
    ]);
    await Promise.all([
      resumeUpload({ client: restartedClient, session: sa, source: source(a, "parallel-a"), send: sender() }),
      resumeUpload({ client: restartedClient, session: sb, source: source(b, "parallel-b"), send: sender() }),
    ]);
    const finalStore = await readStore(path.join(WORK,"service-store.json"));
    expect(Buffer.from(finalStore.sessions[sa.upload_id].bytes, "base64")).toEqual(a);
    expect(Buffer.from(finalStore.sessions[sb.upload_id].bytes, "base64")).toEqual(b);
    await fixture.stop();
  });
});
