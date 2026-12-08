import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAdminUserId } from "@/lib/admin-auth";
import { IMAGE_SPEC, PLACE_IMAGE_BUCKET, type ImageKind } from "@/lib/image-spec";
import { readWebpInfo } from "@/lib/webp-header";

// 파일명이 매번 새 UUID라 내용이 바뀌지 않으므로 오래 캐시해도 안전하다 (재방문 egress 절감).
const CACHE_CONTROL = "31536000";

function getFile(form: FormData, key: string): File | null {
  const value = form.get(key);
  return value instanceof File ? value : null;
}

/** 실제 바이트 기준으로 WebP 여부, 정확한 해상도, 용량 상한을 검사한다. */
async function validate(file: File, kind: ImageKind): Promise<string | null> {
  const spec = IMAGE_SPEC[kind];
  if (file.size > spec.maxBytes) {
    return `${kind}: ${spec.maxBytes} bytes 이하만 허용 (현재 ${file.size})`;
  }
  const info = readWebpInfo(new Uint8Array(await file.arrayBuffer()));
  if (!info) return `${kind}: WebP 파일이 아님`;
  if (info.width !== spec.width || info.height !== spec.height) {
    return `${kind}: ${spec.width}x${spec.height}만 허용 (현재 ${info.width}x${info.height})`;
  }
  return null;
}

export async function POST(req: Request) {
  const adminId = await getAdminUserId(req);
  if (!adminId) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  if (!supabaseUrl || !secretKey) {
    return NextResponse.json({ error: "Storage is not configured" }, { status: 500 });
  }

  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "Invalid form data" }, { status: 400 });

  const image = getFile(form, "image");
  const thumbnail = getFile(form, "thumbnail");
  if (!image || !thumbnail) {
    return NextResponse.json({ error: "image and thumbnail are required" }, { status: 400 });
  }

  const invalid = (await validate(image, "main")) ?? (await validate(thumbnail, "thumbnail"));
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });

  const supabase = createClient(supabaseUrl, secretKey);
  const id = crypto.randomUUID();
  const imagePath = `places/${id}.webp`;
  const thumbnailPath = `thumbnail/${id}.webp`;
  const uploadOptions = { contentType: "image/webp", cacheControl: CACHE_CONTROL };

  const { error: imageError } = await supabase.storage
    .from(PLACE_IMAGE_BUCKET)
    .upload(imagePath, image, uploadOptions);
  if (imageError) {
    return NextResponse.json({ error: "Upload failed" }, { status: 500 });
  }

  const { error: thumbnailError } = await supabase.storage
    .from(PLACE_IMAGE_BUCKET)
    .upload(thumbnailPath, thumbnail, uploadOptions);
  if (thumbnailError) {
    // 본문만 올라간 채로 남지 않도록 정리
    await supabase.storage.from(PLACE_IMAGE_BUCKET).remove([imagePath]);
    return NextResponse.json({ error: "Upload failed" }, { status: 500 });
  }

  return NextResponse.json({
    img_url: supabase.storage.from(PLACE_IMAGE_BUCKET).getPublicUrl(imagePath).data.publicUrl,
    thumbnail_url: supabase.storage.from(PLACE_IMAGE_BUCKET).getPublicUrl(thumbnailPath).data.publicUrl,
  });
}
