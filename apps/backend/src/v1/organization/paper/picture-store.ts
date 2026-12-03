import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { env } from '../../../config/env.js';

// Where the bytes of a shop's pictures are kept. Nothing outside this file knows whether that
// is a bucket or a folder: only these three verbs. A key is `positive/<shop code>/<id>.<ext>`,
// made by PictureService; a store never invents one and never lists.
export interface PictureStore {
  put(key: string, bytes: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer | null>; // null: there is no such picture
  remove(key: string): Promise<void>; // removing what is not there is not an error
}
export const PICTURE_STORE = Symbol('PICTURE_STORE');

// The owner's bucket. The objects are private: a picture is read through the backend
// (GET /pictures/:id/content), by someone the backend knows to belong to the shop. So nothing
// about the bucket itself is changed, no policy and no public access, and the key in use only
// ever needs to put, get and delete under positive/.
export class S3PictureStore implements PictureStore {
  private readonly s3 = new S3Client({ region: env.AWS_REGION!, credentials: { accessKeyId: env.AWS_ACCESS_KEY_ID!, secretAccessKey: env.AWS_SECRET_ACCESS_KEY! } });
  private readonly bucket = env.S3_BUCKET!;

  async put(key: string, bytes: Buffer, contentType: string) {
    await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: bytes, ContentType: contentType }));
  }
  async get(key: string) {
    try {
      const r = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return Buffer.from(await r.Body!.transformToByteArray());
    } catch (e) {
      if ((e as { name?: string }).name === 'NoSuchKey') return null;
      throw e;
    }
  }
  async remove(key: string) {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}

// A folder on this machine: development without a bucket, and every test.
export class DiskPictureStore implements PictureStore {
  constructor(private readonly dir = env.PICTURE_DIR) {}
  private path(key: string) {
    // A key is made by us from a shop's code and a uuid; still, it never leaves the folder.
    if (key.includes('..')) throw new Error(`not a picture key: ${key}`);
    return join(this.dir, key);
  }
  async put(key: string, bytes: Buffer) {
    await mkdir(dirname(this.path(key)), { recursive: true });
    await writeFile(this.path(key), bytes);
  }
  async get(key: string) {
    return readFile(this.path(key)).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return null; throw e; });
  }
  async remove(key: string) {
    await rm(this.path(key), { force: true });
  }
}

export const pictureStore = (): PictureStore => (env.PICTURE_STORE === 's3' ? new S3PictureStore() : new DiskPictureStore());
