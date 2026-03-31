import { Client } from "minio";

export const minioClient = new Client({
  endPoint: new URL(process.env.S3_ENDPOINT || "http://localhost:9000").hostname,
  port: parseInt(new URL(process.env.S3_ENDPOINT || "http://localhost:9000").port || "9000", 10),
  useSSL: (process.env.S3_ENDPOINT || "").startsWith("https"),
  accessKey: process.env.S3_ACCESS_KEY || "minioadmin",
  secretKey: process.env.S3_SECRET_KEY || "minioadmin",
});

const BUCKET = process.env.S3_BUCKET || "aiwiz-projects";

export async function ensureBucket(): Promise<void> {
  const exists = await minioClient.bucketExists(BUCKET);
  if (!exists) {
    await minioClient.makeBucket(BUCKET, process.env.S3_REGION || "us-east-1");
  }
}

export async function uploadBuffer(key: string, buffer: Buffer, contentType?: string): Promise<string> {
  await ensureBucket();
  await minioClient.putObject(BUCKET, key, buffer, buffer.length, {
    "Content-Type": contentType || "application/octet-stream",
  });
  return key;
}

export async function downloadBuffer(key: string): Promise<Buffer> {
  const stream = await minioClient.getObject(BUCKET, key);
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export async function getPresignedUrl(key: string, expirySeconds = 3600): Promise<string> {
  return minioClient.presignedGetObject(BUCKET, key, expirySeconds);
}

export async function deleteObject(key: string): Promise<void> {
  await minioClient.removeObject(BUCKET, key);
}

export async function listObjects(prefix: string): Promise<string[]> {
  await ensureBucket();
  return new Promise((resolve, reject) => {
    const keys: string[] = [];
    const stream = minioClient.listObjectsV2(BUCKET, prefix, true);
    stream.on("data", (obj) => { if (obj.name) keys.push(obj.name); });
    stream.on("error", reject);
    stream.on("end", () => resolve(keys));
  });
}
