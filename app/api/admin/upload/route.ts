import { NextResponse } from "next/server";
import { getAdminUserId } from "@/lib/admin-auth";
import { MAX_UPLOAD_BYTES } from "@/lib/image-spec";
import { InvalidImageError, uploadPlaceImages } from "@/lib/place-image-storage";

function getFile(form: FormData, key: string): File | null {
  const value = form.get(key);
  return value instanceof File && value.size > 0 ? value : null;
}

/**
 * 장소 사진 업로드.
 * - image: 대표 이미지로 쓸 영역 (필수)
 * - thumbnail: 썸네일로 쓸 영역 (없으면 image에서 만든다)
 * 보낸 포맷·크기와 상관없이 서버가 규격(lib/image-spec.ts)의 WebP로 다시 인코딩해서 저장한다.
 */
export async function POST(req: Request) {
  const adminId = await getAdminUserId(req);
  if (!adminId) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "Invalid form data" }, { status: 400 });

  const image = getFile(form, "image");
  const thumbnail = getFile(form, "thumbnail");
  if (!image) return NextResponse.json({ error: "image is required" }, { status: 400 });

  for (const file of [image, thumbnail]) {
    if (file && file.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: `파일은 ${MAX_UPLOAD_BYTES} bytes 이하만 허용 (현재 ${file.size})` },
        { status: 400 }
      );
    }
  }

  try {
    const urls = await uploadPlaceImages(
      Buffer.from(await image.arrayBuffer()),
      thumbnail ? Buffer.from(await thumbnail.arrayBuffer()) : null
    );
    return NextResponse.json(urls);
  } catch (e) {
    if (e instanceof InvalidImageError) {
      return NextResponse.json({ error: e.message }, { status: 400 });
    }
    console.error("place image upload failed:", e);
    return NextResponse.json({ error: "Upload failed" }, { status: 500 });
  }
}
