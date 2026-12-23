import sharp from "sharp";
import { createClient } from "@supabase/supabase-js";
import { prisma } from "@/lib/prisma";
import { IMAGE_SPEC, PLACE_IMAGE_BUCKET, type ImageKind } from "@/lib/image-spec";

// 파일명이 매번 새 UUID라 내용이 바뀌지 않으므로 오래 캐시해도 안전하다 (재방문 egress 절감).
const CACHE_CONTROL = "31536000";
const MIN_QUALITY = 40;

export class InvalidImageError extends Error {}

function getBucket() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  if (!supabaseUrl || !secretKey) throw new Error("Storage is not configured");
  const client = createClient(supabaseUrl, secretKey, { auth: { persistSession: false } });
  return client.storage.from(PLACE_IMAGE_BUCKET);
}

function publicPrefix(): string | null {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!supabaseUrl) return null;
  return `${supabaseUrl.replace(/\/$/, "")}/storage/v1/object/public/${PLACE_IMAGE_BUCKET}/`;
}

/** 버킷 공개 URL이면 객체 경로를, 아니면 null을 돌려준다. */
function toObjectPath(url: string | null): string | null {
  const prefix = publicPrefix();
  if (!url || !prefix || !url.startsWith(prefix)) return null;
  const path = decodeURIComponent(url.slice(prefix.length).split("?")[0]);
  return path === "" ? null : path;
}

/** place.img_url / thumbnail_url 로 저장해도 되는 값인지 (우리 버킷의 파일만 허용). */
export function isPlaceImageUrl(url: string | null): boolean {
  return url === null || toObjectPath(url) !== null;
}

/**
 * 어떤 이미지든 규격(정확한 해상도, WebP, 용량 상한)으로 다시 인코딩한다.
 * 비율이 다르면 가운데를 기준으로 잘라 채운다.
 */
export async function encodeToSpec(input: Buffer, kind: ImageKind): Promise<Buffer> {
  const spec = IMAGE_SPEC[kind];
  try {
    for (let quality = Math.round(spec.quality * 100); quality >= MIN_QUALITY; quality -= 10) {
      const out = await sharp(input)
        .rotate() // EXIF 방향 반영
        .resize(spec.width, spec.height, { fit: "cover", position: "centre" })
        .webp({ quality })
        .toBuffer();
      if (out.length <= spec.maxBytes) return out;
    }
  } catch {
    throw new InvalidImageError(`${kind}: 읽을 수 없는 이미지`);
  }
  throw new InvalidImageError(`${kind}: ${spec.maxBytes} bytes 이하로 줄일 수 없음`);
}

/**
 * 대표 이미지와 썸네일을 규격으로 변환해 올리고 공개 URL을 돌려준다.
 * 썸네일 원본이 없으면 대표 이미지에서 만든다.
 */
export async function uploadPlaceImages(
  mainSource: Buffer,
  thumbnailSource: Buffer | null
): Promise<{ img_url: string; thumbnail_url: string }> {
  const [main, thumbnail] = await Promise.all([
    encodeToSpec(mainSource, "main"),
    encodeToSpec(thumbnailSource ?? mainSource, "thumbnail"),
  ]);

  const bucket = getBucket();
  const id = crypto.randomUUID();
  const mainPath = `${IMAGE_SPEC.main.folder}/${id}.webp`;
  const thumbnailPath = `${IMAGE_SPEC.thumbnail.folder}/${id}.webp`;
  const options = { contentType: "image/webp", cacheControl: CACHE_CONTROL };

  const { error: mainError } = await bucket.upload(mainPath, main, options);
  if (mainError) throw new Error(`upload ${mainPath}: ${mainError.message}`);

  const { error: thumbnailError } = await bucket.upload(thumbnailPath, thumbnail, options);
  if (thumbnailError) {
    // 대표 이미지만 올라간 채로 남지 않도록 정리
    await bucket.remove([mainPath]);
    throw new Error(`upload ${thumbnailPath}: ${thumbnailError.message}`);
  }

  return {
    img_url: bucket.getPublicUrl(mainPath).data.publicUrl,
    thumbnail_url: bucket.getPublicUrl(thumbnailPath).data.publicUrl,
  };
}

/**
 * 더 이상 쓰지 않는 이미지 파일을 버킷에서 지운다 (사진 교체, 장소 삭제 후 호출).
 * 다른 장소가 아직 참조하는 파일은 남긴다. 실패해도 저장 자체는 이미 끝났으므로 던지지 않는다.
 */
export async function removeUnusedPlaceImages(urls: (string | null)[]): Promise<void> {
  try {
    const paths: string[] = [];
    for (const url of new Set(urls)) {
      const path = toObjectPath(url);
      if (!url || !path) continue;
      const stillUsed = await prisma.place.count({
        where: { OR: [{ imgUrl: url }, { thumbnailUrl: url }] },
      });
      if (stillUsed === 0) paths.push(path);
    }
    if (paths.length === 0) return;
    const { error } = await getBucket().remove(paths);
    if (error) console.error("place image cleanup failed:", error.message);
  } catch (e) {
    console.error("place image cleanup failed:", e);
  }
}
