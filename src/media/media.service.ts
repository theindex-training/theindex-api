import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomUUID } from 'crypto';
import { Readable } from 'stream';
import { In, Repository } from 'typeorm';
import {
  ListMediaQueryDto,
  MEDIA_PAGE_SIZE_DEFAULT,
} from './dto/list-media.query.dto';
import { UpdateMediaDto } from './dto/update-media.dto';
import { UploadMediaDto } from './dto/upload-media.dto';
import {
  MediaConfig,
  isProduction,
  loadMediaConfig,
  loadPrivateMediaConfig,
} from './media.config';
import { MediaEntity, MediaFile } from './media.entity';
import {
  MEDIA_KINDS,
  MediaArea,
  MediaKind,
  contentTypeOf,
  itemFolder,
} from './media-kind';
import {
  OG_SIZE,
  ProcessedFile,
  UnsupportedImageError,
  processImage,
} from './media-processing';
import { BADGE_IMAGE_WIDTHS, badgeImageFiles } from './badge-image-processing';
import { LocalMediaStorage, MediaStorage } from './media-storage';
import {
  PROFILE_PHOTO_SIZES,
  PhotoCrop,
  cropArea,
  profileOriginal,
  profilePhotoFiles,
} from './profile-photo-processing';

/** The parts of an uploaded file the service needs (a multer file has them). */
export interface UploadedMediaFile {
  buffer: Buffer;
  originalname?: string;
  size: number;
}

export interface MediaFileResponse {
  url: string;
  width: number;
  height: number;
}

export interface MediaResponse {
  id: string;
  altText: string;
  width: number;
  height: number;
  /** The master file: full size, upright, metadata removed. */
  url: string;
  /** WebP versions for `srcset`, narrowest first. */
  variants: MediaFileResponse[];
  /** 1200×630 JPEG crop for social previews. */
  ogImage: MediaFileResponse;
  originalFilename: string | null;
  sizeBytes: number;
  uploadedByAccountId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * An image as the public site gets it: the URLs, sizes and alt text, without the back office's
 * fields (file name, uploader).
 */
export interface PublicMedia {
  url: string;
  width: number;
  height: number;
  altText: string;
  /** WebP versions for `srcset`, narrowest first. */
  variants: MediaFileResponse[];
  /** 1200×630 JPEG crop for social previews. */
  ogImage: MediaFileResponse;
}

/** Kinds stored as uploaded, without processing: documents. */
export type DocumentKind = MediaKind.WORKOUT_PDF;

/** What each document kind is stored as. */
const DOCUMENT_FILES: Record<DocumentKind, { name: string }> = {
  [MediaKind.WORKOUT_PDF]: { name: 'original.pdf' },
};

/** A stored document as the owning feature shows it (e.g. a workout's source PDF). */
export interface StoredDocument {
  id: string;
  originalFilename: string | null;
  sizeBytes: number;
  uploadedAt: Date;
}

/** A document ready to be streamed to the client. */
export interface DocumentDownload {
  document: StoredDocument;
  contentType: string;
  /** The name to offer: the original file name, or the id with the stored file's extension. */
  filename: string;
  size: number;
  stream: Readable;
}

/** The URLs of a profile photo's square sizes. */
export interface ProfilePhotoUrls {
  /** 512 × 512 px. */
  url: string;
  /** 128 × 128 px, for small avatars (lists, the navigation). */
  thumbnailUrl: string;
}

/** An image the API streams itself (from the private area). */
export interface PrivateImage {
  contentType: string;
  size: number;
  stream: Readable;
}

export interface MediaPage {
  items: MediaResponse[];
  total: number;
  page: number;
  pageSize: number;
}

@Injectable()
export class MediaService {
  private readonly logger = new Logger(MediaService.name);
  private cached?: { config: MediaConfig; storage: MediaStorage };
  private cachedPrivate?: MediaStorage;

  constructor(
    @InjectRepository(MediaEntity)
    private readonly repo: Repository<MediaEntity>,
  ) {}

  /**
   * Processes and stores an uploaded article image, then records it. The files are written
   * first; if the row can't be saved, they are removed again, so storage never keeps files
   * without a row.
   */
  async upload(
    file: UploadedMediaFile | undefined,
    dto: UploadMediaDto,
    accountId: string | null,
  ): Promise<MediaResponse> {
    if (!file?.buffer?.length) {
      throw new BadRequestException('file is required');
    }
    const { storage } = this.setup();

    let processed: Awaited<ReturnType<typeof processImage>>;
    try {
      processed = await processImage(file.buffer);
    } catch (error) {
      if (error instanceof UnsupportedImageError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }

    const id = randomUUID();
    const folder = itemFolder(MediaKind.ARTICLE_IMAGE, id);
    const files = [processed.master, ...processed.variants, processed.og];
    const saved = await this.writeThenRecord(storage, folder, async () => {
      for (const f of files) await storage.write(`${folder}/${f.name}`, f.data);
      return this.repo.save(
        this.repo.create({
          id,
          kind: MediaKind.ARTICLE_IMAGE,
          altText: dto.altText,
          masterPath: `${folder}/${processed.master.name}`,
          width: processed.master.width,
          height: processed.master.height,
          variants: processed.variants.map((v) => fileOf(folder, v)),
          ogPath: `${folder}/${processed.og.name}`,
          originalFilename: originalName(file.originalname),
          sizeBytes: file.size,
          uploadedByAccountId: accountId,
        }),
      );
    });
    return this.toResponse(saved);
  }

  /**
   * Stores a document as it was uploaded (the caller has checked that it is one: e.g. a PDF the
   * workout import could read). The same file uploaded again is stored once: its earlier item
   * is returned. Answers 503 when the kind's storage area is not configured.
   */
  async storeDocument(
    kind: DocumentKind,
    file: UploadedMediaFile,
    accountId: string | null,
  ): Promise<StoredDocument> {
    if (!file?.buffer?.length) {
      throw new BadRequestException('file is required');
    }
    const storage = this.storage(MEDIA_KINDS[kind].area);
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const existing = await this.repo.findOne({
      where: { kind, sha256 },
      order: { createdAt: 'ASC' },
    });
    if (existing) return storedDocument(existing);

    const id = randomUUID();
    const folder = itemFolder(kind, id);
    const path = `${folder}/${DOCUMENT_FILES[kind].name}`;
    const saved = await this.writeThenRecord(storage, folder, async () => {
      await storage.write(path, file.buffer);
      return this.repo.save(
        this.repo.create({
          id,
          kind,
          masterPath: path,
          originalFilename: originalName(file.originalname),
          sizeBytes: file.buffer.length,
          sha256,
          uploadedByAccountId: accountId,
        }),
      );
    });
    return storedDocument(saved);
  }

  /** A stored document of the kind, by id, if there is one. */
  async findDocument(
    kind: DocumentKind,
    id: string,
  ): Promise<StoredDocument | null> {
    const row = await this.repo.findOne({ where: { id, kind } });
    return row ? storedDocument(row) : null;
  }

  /**
   * A stored document of the kind, to stream it. 404 when there is no such document (another
   * kind's id included) or its file is missing from the storage (which is logged).
   */
  async openDocument(
    kind: DocumentKind,
    id: string,
  ): Promise<DocumentDownload> {
    const row = await this.repo.findOne({ where: { id, kind } });
    if (!row) throw new NotFoundException('File not found');
    const file = await this.storage(MEDIA_KINDS[kind].area).open(
      row.masterPath,
    );
    if (!file) {
      this.logger.error(
        `The file of media ${row.id} is missing: ${row.masterPath}`,
      );
      throw new NotFoundException('File not found');
    }
    const extension = /\.[a-z0-9]+$/i.exec(row.masterPath)?.[0] ?? '';
    return {
      document: storedDocument(row),
      contentType: contentTypeOf(row.masterPath),
      filename: row.originalFilename || `${row.id}${extension}`,
      size: file.size,
      stream: file.stream,
    };
  }

  /**
   * Keeps an uploaded picture as a private profile photo original (profile-photo-processing.ts):
   * upright, at most 2048 px, without metadata. 400 for anything but a JPEG, PNG or WebP.
   */
  async storeProfilePhotoOriginal(
    file: UploadedMediaFile | undefined,
    accountId: string | null,
  ): Promise<MediaEntity> {
    if (!file?.buffer?.length) {
      throw new BadRequestException('file is required');
    }
    const kind = MediaKind.PROFILE_PHOTO_ORIGINAL;
    const storage = this.storage(MEDIA_KINDS[kind].area);
    let original: Awaited<ReturnType<typeof profileOriginal>>;
    try {
      original = await profileOriginal(file.buffer);
    } catch (error) {
      if (error instanceof UnsupportedImageError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
    const id = randomUUID();
    const folder = itemFolder(kind, id);
    return this.writeThenRecord(storage, folder, async () => {
      await storage.write(`${folder}/${original.name}`, original.data);
      return this.repo.save(
        this.repo.create({
          id,
          kind,
          masterPath: `${folder}/${original.name}`,
          width: original.width,
          height: original.height,
          originalFilename: originalName(file.originalname),
          sizeBytes: file.size,
          uploadedByAccountId: accountId,
        }),
      );
    });
  }

  /**
   * Crops a stored original into a new public profile photo (a new id, so new URLs). 400 when
   * the crop can't be used on it (outside, not square, too small); 404 for an unknown original.
   */
  async createProfilePhoto(
    originalId: string,
    crop: PhotoCrop,
    accountId: string | null,
  ): Promise<MediaEntity> {
    const original = await this.repo.findOne({
      where: { id: originalId, kind: MediaKind.PROFILE_PHOTO_ORIGINAL },
    });
    if (!original) throw new NotFoundException('Profile photo not found');
    const result = cropArea(original.width!, original.height!, crop);
    if ('error' in result) throw new BadRequestException(result.error);

    const data = await this.readPrivate(original);
    const files = await profilePhotoFiles(data, crop.rotation, result.area);
    const kind = MediaKind.PROFILE_PHOTO;
    const { storage } = this.setup();
    const id = randomUUID();
    const folder = itemFolder(kind, id);
    const largest = files[files.length - 1];
    return this.writeThenRecord(storage, folder, async () => {
      for (const f of files) await storage.write(`${folder}/${f.name}`, f.data);
      return this.repo.save(
        this.repo.create({
          id,
          kind,
          masterPath: `${folder}/${largest.name}`,
          width: largest.width,
          height: largest.height,
          variants: files.map((f) => fileOf(folder, f)),
          originalFilename: null,
          sizeBytes: files.reduce((sum, f) => sum + f.data.length, 0),
          uploadedByAccountId: accountId,
        }),
      );
    });
  }

  /**
   * Stores a badge's artwork as public WebPs (badge-image-processing.ts). 400 for anything but a
   * PNG, WebP or JPEG.
   */
  async storeBadgeImage(
    file: UploadedMediaFile | undefined,
    accountId: string | null,
  ): Promise<MediaEntity> {
    if (!file?.buffer?.length) {
      throw new BadRequestException('file is required');
    }
    let files: ProcessedFile[];
    try {
      files = await badgeImageFiles(file.buffer);
    } catch (error) {
      if (error instanceof UnsupportedImageError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
    const kind = MediaKind.BADGE_IMAGE;
    const storage = this.storage(MEDIA_KINDS[kind].area);
    const id = randomUUID();
    const folder = itemFolder(kind, id);
    const largest = files[files.length - 1];
    return this.writeThenRecord(storage, folder, async () => {
      for (const f of files) await storage.write(`${folder}/${f.name}`, f.data);
      return this.repo.save(
        this.repo.create({
          id,
          kind,
          masterPath: `${folder}/${largest.name}`,
          width: largest.width,
          height: largest.height,
          variants: files.map((f) => fileOf(folder, f)),
          originalFilename: originalName(file.originalname),
          sizeBytes: files.reduce((sum, f) => sum + f.data.length, 0),
          uploadedByAccountId: accountId,
        }),
      );
    });
  }

  /**
   * The URLs of badge images, by id (`url` 512 px wide, `smallUrl` 256); ids that aren't a badge
   * image are left out. Needs the media settings only when there is something to resolve.
   */
  async badgeImageUrls(
    ids: (string | null | undefined)[],
  ): Promise<Map<string, { url: string; smallUrl: string }>> {
    const unique = [...new Set(ids.filter((id): id is string => !!id))];
    const result = new Map<string, { url: string; smallUrl: string }>();
    if (!unique.length) return result;
    const rows = await this.repo.find({
      where: { id: In(unique), kind: MediaKind.BADGE_IMAGE },
    });
    if (!rows.length) return result;
    const { publicUrl } = this.setup().config;
    for (const row of rows) {
      const bySize = (width: number) =>
        row.variants?.find((v) => v.width === width)?.path ?? row.masterPath;
      result.set(row.id, {
        url: `${publicUrl}/${row.masterPath}`,
        smallUrl: `${publicUrl}/${bySize(BADGE_IMAGE_WIDTHS[0])}`,
      });
    }
    return result;
  }

  /**
   * A badge image's largest file (512 px wide, transparent WebP), to stream it from the API's own
   * address: a canvas in the app can draw it then (the public media host is another origin).
   * 404 when it isn't a badge image or its file is missing (which is logged).
   */
  async openBadgeImage(id: string): Promise<PrivateImage> {
    const row = await this.repo.findOne({
      where: { id, kind: MediaKind.BADGE_IMAGE },
    });
    const file = row
      ? await this.storage(MEDIA_KINDS[MediaKind.BADGE_IMAGE].area).open(
          row.masterPath,
        )
      : null;
    if (!row || !file) {
      if (row) {
        this.logger.error(
          `The file of media ${row.id} is missing: ${row.masterPath}`,
        );
      }
      throw new NotFoundException('This badge has no artwork');
    }
    return {
      contentType: contentTypeOf(row.masterPath),
      size: file.size,
      stream: file.stream,
    };
  }

  /** A profile photo original, to stream it to its owner. 404 when it (or its file) is gone. */
  async openProfilePhotoOriginal(id: string): Promise<PrivateImage> {
    const row = await this.repo.findOne({
      where: { id, kind: MediaKind.PROFILE_PHOTO_ORIGINAL },
    });
    const file = row ? await this.privateStorage().open(row.masterPath) : null;
    if (!row || !file) {
      if (row) {
        this.logger.error(
          `The file of media ${row.id} is missing: ${row.masterPath}`,
        );
      }
      throw new NotFoundException('Profile photo not found');
    }
    return {
      contentType: contentTypeOf(row.masterPath),
      size: file.size,
      stream: file.stream,
    };
  }

  /**
   * The URLs of profile photos, by id; ids that aren't a profile photo are left out. Needs the
   * media settings only when there is something to resolve.
   */
  async profilePhotoUrls(
    ids: string[],
  ): Promise<Map<string, ProfilePhotoUrls>> {
    const unique = [...new Set(ids)];
    const result = new Map<string, ProfilePhotoUrls>();
    if (!unique.length) return result;
    const rows = await this.repo.find({
      where: { id: In(unique), kind: MediaKind.PROFILE_PHOTO },
    });
    for (const row of rows) result.set(row.id, this.profilePhotoUrlsOf(row));
    return result;
  }

  /** The URLs of one stored profile photo. */
  profilePhotoUrlsOf(row: MediaEntity): ProfilePhotoUrls {
    const { publicUrl } = this.setup().config;
    const bySize = (size: number) =>
      row.variants!.find((v) => v.width === size) ?? {
        path: row.masterPath,
      };
    return {
      url: `${publicUrl}/${bySize(PROFILE_PHOTO_SIZES[1]).path}`,
      thumbnailUrl: `${publicUrl}/${bySize(PROFILE_PHOTO_SIZES[0]).path}`,
    };
  }

  /**
   * Deletes media items and their files (for kinds their owning feature replaces, such as profile
   * photos). Files are removed after the rows; a file that can't be removed is logged, not
   * thrown, since its row is already gone.
   */
  async removeItems(ids: string[]): Promise<void> {
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return;
    const rows = await this.repo.find({ where: { id: In(unique) } });
    if (!rows.length) return;
    await this.repo.delete({ id: In(rows.map((r) => r.id)) });
    for (const row of rows) {
      const folder = itemFolder(row.kind, row.id);
      try {
        await this.storage(MEDIA_KINDS[row.kind].area).removeFolder(folder);
      } catch (error) {
        this.logger.error(
          `Could not remove the files of media ${folder}`,
          error,
        );
      }
    }
  }

  /** A private item's main file, read whole (a profile photo original: at most a few MB). */
  private async readPrivate(row: MediaEntity): Promise<Buffer> {
    const file = await this.privateStorage().open(row.masterPath);
    if (!file) {
      this.logger.error(
        `The file of media ${row.id} is missing: ${row.masterPath}`,
      );
      throw new NotFoundException('Profile photo not found');
    }
    const chunks: Buffer[] = [];
    for await (const chunk of file.stream) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  }

  /** The article image library, newest first. */
  async list(q: ListMediaQueryDto): Promise<MediaPage> {
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? MEDIA_PAGE_SIZE_DEFAULT;
    const [rows, total] = await this.repo.findAndCount({
      where: { kind: MediaKind.ARTICLE_IMAGE },
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return {
      items: rows.map((r) => this.toResponse(r)),
      total,
      page,
      pageSize,
    };
  }

  async get(id: string): Promise<MediaResponse> {
    return this.toResponse(await this.findOrFail(id));
  }

  async update(id: string, dto: UpdateMediaDto): Promise<MediaResponse> {
    const media = await this.findOrFail(id);
    media.altText = dto.altText;
    return this.toResponse(await this.repo.save(media));
  }

  /**
   * The public view of the given article images, by id; ids that match no article image (other
   * kinds included: they are never public) are left out. Needs the
   * media settings only when there is something to resolve, so articles without images work
   * even before media is configured.
   */
  async publicMedia(ids: string[]): Promise<Map<string, PublicMedia>> {
    const unique = [...new Set(ids)];
    const result = new Map<string, PublicMedia>();
    if (!unique.length) return result;
    const rows = await this.repo.find({
      where: { id: In(unique), kind: MediaKind.ARTICLE_IMAGE },
    });
    for (const media of rows) {
      const { url, width, height, altText, variants, ogImage } =
        this.toResponse(media);
      result.set(media.id, { url, width, height, altText, variants, ogImage });
    }
    return result;
  }

  /** An article image: the library's routes see no other kind. */
  private async findOrFail(id: string): Promise<MediaEntity> {
    const media = await this.repo.findOne({
      where: { id, kind: MediaKind.ARTICLE_IMAGE },
    });
    if (!media) throw new NotFoundException('Media not found');
    return media;
  }

  /**
   * Runs `write` (which writes the item's files, then saves its row). If it fails, the item's
   * folder is removed again, so storage never keeps files without a row.
   */
  private async writeThenRecord(
    storage: MediaStorage,
    folder: string,
    write: () => Promise<MediaEntity>,
  ): Promise<MediaEntity> {
    try {
      return await write();
    } catch (error) {
      await storage
        .removeFolder(folder)
        .catch((cleanupError: unknown) =>
          this.logger.error(
            `Could not remove media files of failed upload ${folder}`,
            cleanupError,
          ),
        );
      throw error;
    }
  }

  /** An article image as the API answers it (the image columns are set on that kind). */
  private toResponse(media: MediaEntity): MediaResponse {
    const { publicUrl } = this.setup().config;
    const url = (path: string) => `${publicUrl}/${path}`;
    return {
      id: media.id,
      altText: media.altText!,
      width: media.width!,
      height: media.height!,
      url: url(media.masterPath),
      variants: media.variants!.map((v) => ({
        url: url(v.path),
        width: v.width,
        height: v.height,
      })),
      ogImage: { url: url(media.ogPath!), ...OG_SIZE },
      originalFilename: media.originalFilename,
      sizeBytes: media.sizeBytes,
      uploadedByAccountId: media.uploadedByAccountId,
      createdAt: media.createdAt,
      updatedAt: media.updatedAt,
    };
  }

  private storage(area: MediaArea): MediaStorage {
    return area === 'public' ? this.setup().storage : this.privateStorage();
  }

  /**
   * The private area's storage, resolved on first use, apart from the public one: either works
   * without the other. A missing or invalid setting answers 503 and is logged.
   */
  private privateStorage(): MediaStorage {
    if (this.cachedPrivate) return this.cachedPrivate;
    let storageDir: string;
    try {
      ({ storageDir } = loadPrivateMediaConfig(process.env, {
        production: isProduction(process.env),
      }));
    } catch (error) {
      this.logger.error((error as Error).message);
      throw new ServiceUnavailableException('Media storage is not configured');
    }
    this.cachedPrivate = new LocalMediaStorage(storageDir);
    return this.cachedPrivate;
  }

  /**
   * Public config and storage, resolved on first use. A missing or invalid setting answers 503
   * and is logged; it never stops the API from starting (see media.config.ts).
   */
  private setup(): { config: MediaConfig; storage: MediaStorage } {
    if (this.cached) return this.cached;
    let config: MediaConfig;
    try {
      config = loadMediaConfig(process.env, {
        production: isProduction(process.env),
      });
    } catch (error) {
      this.logger.error((error as Error).message);
      throw new ServiceUnavailableException('Media storage is not configured');
    }
    this.cached = { config, storage: new LocalMediaStorage(config.storageDir) };
    return this.cached;
  }
}

function fileOf(folder: string, file: ProcessedFile): MediaFile {
  return {
    path: `${folder}/${file.name}`,
    width: file.width,
    height: file.height,
  };
}

function originalName(name: string | undefined): string | null {
  return name?.slice(0, 255) || null;
}

/** A document's row as the owning feature shows it. */
export function storedDocument(row: MediaEntity): StoredDocument {
  return {
    id: row.id,
    originalFilename: row.originalFilename,
    sizeBytes: row.sizeBytes,
    uploadedAt: row.createdAt,
  };
}
