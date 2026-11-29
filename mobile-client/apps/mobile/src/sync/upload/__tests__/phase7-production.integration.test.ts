/** @jest-environment node */
import { promises as fs } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { createApiClient, endpoints } from "@librephotos/api-client";
import { resumeUpload, type ChunkSender, type ChunkSource } from "../resumable";
import { z } from "zod";
import { isRecord } from "@/lib/guards";

// A generated, short-lived fixture prepared by test-phase7-service-ui.py.
// Default unit runs explicitly skip this real frozen-service integration.
const qaFile:unknown = process.env.PHOTO_FUSION_UPLOAD_QA;
(typeof qaFile==="string"&&qaFile ? describe : describe.skip)("Actual mobile upload to the frozen production service", () => {
  it("recovers lost acknowledgement and publishes exact bytes once", async () => {
    if (typeof qaFile!=="string"||!qaFile) throw new Error("An explicit generated QA fixture is required");
    const qa=z.object({url:z.string(),token:z.string(),userId:z.number().int().positive(),work:z.string(),jpeg:z.string()}).parse(JSON.parse(await fs.readFile(qaFile,"utf8")));
    expect(new URL(qa.url).hostname).toBe("127.0.0.1");
    const bytes = Buffer.concat([await fs.readFile(qa.jpeg), Buffer.alloc(2 * 1024 * 1024 + 41, 0x5a)]);
    const md5 = createHash("md5").update(bytes).digest("hex");
    const client = createApiClient({ baseUrl: qa.url, tokens: {
      getAccessToken: () => qa.token, getRefreshToken: () => null,
      setAccessToken: () => {}, clearTokens: () => {},
    }});
    const source: ChunkSource = {
      read: async (offset, length) => {
        const uri = path.join(qa.work, `chunk-${offset}.part`);
        await fs.writeFile(uri, bytes.subarray(offset, offset + length));
        return { uri, dispose: async () => { await fs.rm(uri, { force: true }); } };
      }, unchanged: async () => true,
    };
    let dropped = false;
    const send: ChunkSender = async input => {
      const form = new FormData();
      form.append("file", new Blob([await fs.readFile(input.uri)]), "phase7-production.jpg");
      form.append("upload_id", input.uploadId); form.append("offset", String(input.offset));
      form.append("user", String(qa.userId));
      const response = await fetch(`${qa.url}/api/upload/`, { method: "POST",
        headers: { authorization: `Bearer ${qa.token}`, "content-range": `bytes ${input.offset}-${input.offset + input.length - 1}/${input.size}` }, body: form });
      const body:unknown=await response.json();
      if (!response.ok) throw new Error(`Production upload HTTP ${response.status}: ${isRecord(body)&&typeof body.detail==="string"?body.detail:""}`);
      const value=z.object({upload_id:z.string(),offset:z.number().int().nonnegative()}).parse(body);
      if (!dropped) { dropped = true; throw new Error("generated lost acknowledgement"); }
      return value;
    };
    const session = await endpoints.beginPhotoFusionUpload(client, { md5, size: bytes.length });
    await expect(resumeUpload({ client, session, source, send })).rejects.toThrow("lost acknowledgement");
    const confirmed = await endpoints.fetchPhotoFusionUpload(client, session.upload_id);
    expect(confirmed.offset).toBeGreaterThan(0); expect(confirmed.offset).toBeLessThan(bytes.length);
    await resumeUpload({ client, session: confirmed, source, send });
    // Chunk acceptance and publication are separate production protocol steps.
    const completion = new FormData();
    completion.append("upload_id", session.upload_id); completion.append("md5", md5);
    completion.append("user", String(qa.userId)); completion.append("filename", "phase7-production.jpg");
    await endpoints.completeUpload(client, completion);
    const duplicate = await endpoints.beginPhotoFusionUpload(client, { md5, size: bytes.length });
    expect(duplicate).toMatchObject({ upload_id: session.upload_id, state: "done", offset: bytes.length });
    const noRead = jest.fn(source.read);
    await resumeUpload({ client, session: duplicate, source: { ...source, read: noRead }, send });
    expect(noRead).not.toHaveBeenCalled();
    const hash = md5 + qa.userId;
    const response = await fetch(`${qa.url}/media/photos/${hash}`, { headers: { authorization: `Bearer ${qa.token}` } });
    expect(response.status).toBe(200); expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
    await fs.writeFile(path.join(qa.work, "upload-result.json"), JSON.stringify({
      passed: true, actualProductionFrozenHttp: true, actualMobileResumableModule: true,
      uploadedBytes: bytes.length, md5, imageHash: hash, confirmedOffsetAfterLostReply: confirmed.offset,
      deduplicated: true, platformFileAndSenderAdapters: "Node files and multipart fetch; not Expo native IO or device background",
    }));
  }, 60000);
});
