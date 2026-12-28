import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db } from './db.js';
import type { Ctx } from './engine.js';
import { HttpError } from './util.js';

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MAX_PER_CAMPAIGN = 300;

/** Decides the type from the file's own bytes, never from what the uploader claims. SVG is refused: it can carry scripts. */
function sniff(b: Buffer): string | null {
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 6 && (b.subarray(0, 6).toString('latin1') === 'GIF87a' || b.subarray(0, 6).toString('latin1') === 'GIF89a')) return 'image/gif';
  if (b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  // Audio, for music and ambience.
  const tag = (at: number, text: string) => b.length > at + text.length && b.subarray(at, at + text.length).toString('latin1') === text;
  if (tag(0, 'RIFF') && tag(8, 'WAVE')) return 'audio/wav';
  if (tag(0, 'OggS')) return 'audio/ogg';
  if (tag(0, 'fLaC')) return 'audio/flac';
  if (tag(4, 'ftyp')) return 'audio/mp4';
  if (tag(0, 'ID3')) return 'audio/mpeg';
  // A bare MPEG audio frame: eleven set bits, then a layer. Layer 0 is AAC in an ADTS stream.
  if (b.length > 4 && b[0] === 0xff && (b[1]! & 0xe0) === 0xe0) return (b[1]! & 0x06) === 0 ? 'audio/aac' : 'audio/mpeg';
  return null;
}

/**
 * Uploaded images (map backgrounds, token art). Bytes live on disk, one file per image, named by
 * a random 128-bit id. Images are served by that id without sign-in, because an <image> tag cannot
 * send a token; the id is the secret.
 */
export class Assets {
  constructor(private db: Db, private dir: string) {}

  async upload(ctx: Ctx, bytes: unknown): Promise<{ id: string; url: string }> {
    if (ctx.role === 'spectator') throw new HttpError(403, 'Spectators can only watch');
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw new HttpError(400, 'Send the file as the request body with an image/* or audio/* content type');
    const mime = sniff(bytes);
    if (!mime) throw new HttpError(415, 'Images must be PNG, JPEG, GIF or WebP. Audio must be MP3, OGG, WAV, FLAC, M4A or AAC.');
    if (mime.startsWith('image/') && bytes.length > MAX_IMAGE_BYTES) throw new HttpError(413, 'That image is larger than 8 MB');
    if (mime.startsWith('audio/') && ctx.role !== 'gm') throw new HttpError(403, 'Only the game master can upload audio');
    const count = (await this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM assets WHERE campaign_id = ?', [ctx.campaignId]))!.n;
    if (count >= MAX_PER_CAMPAIGN) throw new HttpError(400, `A campaign can hold ${MAX_PER_CAMPAIGN} uploaded files. Delete some first.`);
    const id = randomBytes(16).toString('hex');
    await mkdir(this.dir, { recursive: true });
    await writeFile(join(this.dir, id), bytes);
    await this.db.run('INSERT INTO assets (id, campaign_id, mime, size, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [id, ctx.campaignId, mime, bytes.length, ctx.userId, Date.now()]);
    return { id, url: `/api/assets/${id}` };
  }

  /** Checks that `id` is an audio file uploaded to this campaign. */
  async requireAudio(ctx: Ctx, id: unknown) {
    const row = typeof id === 'string' ? await this.db.get<{ mime: string }>('SELECT mime FROM assets WHERE id = ? AND campaign_id = ?', [id, ctx.campaignId]) : undefined;
    if (!row?.mime.startsWith('audio/')) throw new HttpError(400, 'Upload the audio file first, then make a track from its id');
  }

  /** Checks that `id` is a picture uploaded to this campaign. */
  async requireImage(ctx: Ctx, id: unknown) {
    const row = typeof id === 'string' ? await this.db.get<{ mime: string }>('SELECT mime FROM assets WHERE id = ? AND campaign_id = ?', [id, ctx.campaignId]) : undefined;
    if (!row?.mime.startsWith('image/')) throw new HttpError(400, 'Upload the picture first, then give the tile its id');
  }

  /** Deletes a file without the permission check, for when the thing that used it is deleted. */
  async discard(campaignId: string, id: string) {
    if (!await this.db.get('SELECT id FROM assets WHERE id = ? AND campaign_id = ?', [id, campaignId])) return;
    await this.db.run('DELETE FROM assets WHERE id = ?', [id]);
    await rm(join(this.dir, id), { force: true });
  }

  list(ctx: Ctx) {
    return this.db.all(`SELECT id, mime, size, created_at AS "createdAt" FROM assets WHERE campaign_id = ? ORDER BY created_at DESC`, [ctx.campaignId]);
  }

  async read(id: string): Promise<{ mime: string; bytes: Buffer }> {
    const row = /^[0-9a-f]{32}$/.test(id) ? await this.db.get<{ mime: string }>('SELECT mime FROM assets WHERE id = ?', [id]) : undefined;
    if (!row) throw new HttpError(404, 'Image not found');
    return { mime: row.mime, bytes: await readFile(join(this.dir, id)) };
  }

  async remove(ctx: Ctx, id: string) {
    if (ctx.role !== 'gm') throw new HttpError(403, 'Only the game master can delete images');
    const row = await this.db.get('SELECT id FROM assets WHERE id = ? AND campaign_id = ?', [id, ctx.campaignId]);
    if (!row) throw new HttpError(404, 'Image not found');
    await this.db.run('DELETE FROM assets WHERE id = ?', [id]);
    await rm(join(this.dir, id), { force: true });
  }

  /** Call before the campaign row is deleted, while its asset rows still exist. */
  async removeAll(campaignId: string) {
    for (const { id } of await this.db.all<{ id: string }>('SELECT id FROM assets WHERE campaign_id = ?', [campaignId]))
      await rm(join(this.dir, id), { force: true });
  }
}
