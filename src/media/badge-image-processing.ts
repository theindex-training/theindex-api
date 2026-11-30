import sharp from 'sharp';
import {
  ProcessedFile,
  SUPPORTED_FORMATS,
  UnsupportedImageError,
} from './media-processing';

/**
 * Badge images (media-kind.ts): the artwork of a month's challenge or an achievement's level,
 * shown on the trainees' Badges page. Transparent PNGs from the designer (1000 × 1120) become
 * WebPs (transparency kept, metadata dropped) at BADGE_IMAGE_WIDTHS, never enlarged.
 */
export const BADGE_IMAGE_WIDTHS = [256, 512] as const;

/** The artwork's shape (1000 × 1120): the height for a width. */
export const BADGE_ASPECT = 1120 / 1000;

export async function badgeImageFiles(input: Buffer): Promise<ProcessedFile[]> {
  let format: string | undefined;
  try {
    ({ format } = await sharp(input).metadata());
  } catch {
    throw new UnsupportedImageError('The file is not a readable image');
  }
  if (!(SUPPORTED_FORMATS as readonly string[]).includes(format ?? '')) {
    throw new UnsupportedImageError(
      `Unsupported image format "${format}"; upload a PNG, WebP or JPEG image`,
    );
  }
  const files: ProcessedFile[] = [];
  for (const width of BADGE_IMAGE_WIDTHS) {
    const { data, info } = await sharp(input)
      .rotate()
      .resize({
        width,
        height: Math.round(width * BADGE_ASPECT),
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 90, alphaQuality: 100 })
      .toBuffer({ resolveWithObject: true });
    files.push({
      name: `w${width}.webp`,
      data,
      width: info.width,
      height: info.height,
    });
  }
  return files;
}
