export type CropArea = { x: number; y: number; width: number; height: number };

type ConvertOptions = {
  maxWidth: number;
  maxHeight?: number;
  quality: number;
  /** true면 maxWidth × maxHeight를 꽉 채우도록 크롭 (crop이 없으면 중앙) */
  cover?: boolean;
  /** 원본 픽셀 기준 크롭 영역. cover와 함께 주면 이 영역을 maxWidth × maxHeight로 맞춘다. */
  crop?: CropArea;
};

export async function resizeForUpload(file: File, options: ConvertOptions): Promise<Blob> {
  const bitmap = await createImageBitmap(file);

  let targetWidth: number;
  let targetHeight: number;
  let sx = 0;
  let sy = 0;
  let sWidth = bitmap.width;
  let sHeight = bitmap.height;

  if (options.cover && options.maxHeight && options.crop) {
    targetWidth = options.maxWidth;
    targetHeight = options.maxHeight;

    // 관리자가 고른 영역. 원본 경계를 넘지 않도록 보정한다.
    sx = Math.max(0, Math.min(options.crop.x, bitmap.width - 1));
    sy = Math.max(0, Math.min(options.crop.y, bitmap.height - 1));
    sWidth = Math.max(1, Math.min(options.crop.width, bitmap.width - sx));
    sHeight = Math.max(1, Math.min(options.crop.height, bitmap.height - sy));
  } else if (options.cover && options.maxHeight) {
    targetWidth = options.maxWidth;
    targetHeight = options.maxHeight;

    // 비율을 유지한 채 타깃을 덮는 최대 영역을 원본 중앙에서 잘라낸다
    const scale = Math.max(targetWidth / bitmap.width, targetHeight / bitmap.height);
    sWidth = targetWidth / scale;
    sHeight = targetHeight / scale;
    sx = (bitmap.width - sWidth) / 2;
    sy = (bitmap.height - sHeight) / 2;
  } else {
    const ratio = Math.min(options.maxWidth / bitmap.width, 1);
    targetWidth = Math.round(bitmap.width * ratio);
    targetHeight = Math.round(bitmap.height * ratio);
  }

  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bitmap.close();
    throw new Error("캔버스 컨텍스트를 생성하지 못했어요.");
  }

  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, sx, sy, sWidth, sHeight, 0, 0, targetWidth, targetHeight);
  bitmap.close();

  // Safari처럼 WebP 인코딩을 못 하는 브라우저는 JPEG로 보낸다.
  // 어느 쪽이든 서버(app/api/admin/upload)가 규격 WebP로 다시 인코딩한다.
  const toBlob = (type: string, quality: number) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

  const webp = await toBlob("image/webp", options.quality);
  if (webp && webp.type === "image/webp") return webp;

  const jpeg = await toBlob("image/jpeg", 0.92);
  if (!jpeg) throw new Error("이미지 변환에 실패했어요.");
  return jpeg;
}
