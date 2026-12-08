#!/usr/bin/env node
/**
 * place_img 버킷 이미지를 lib/image-spec.ts 규격으로 일괄 정리한다.
 *
 *   node scripts/fix-place-images.mjs            # dry-run: 백업 + 검사 + 변환 결과만 출력
 *   node scripts/fix-place-images.mjs --apply    # 업로드(덮어쓰기), thumbnail_url 채우기, 버킷 제한 설정
 *
 * 필요한 환경변수: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY
 * 원본은 backups/place_img-<날짜>/ 에 그대로 저장된다 (이미 받은 파일은 다시 받지 않음).
 *
 * 하는 일
 *  1. place.img_url 이 가리키는 파일 → 1200x600 (2:1 중앙 크롭) WebP q80, 같은 경로에 덮어쓰기
 *  2. place.thumbnail_url 이 가리키는 파일 → 160x160 WebP q75, 같은 경로에 덮어쓰기
 *  3. thumbnail_url 이 비어 있는 장소 → 대표 원본에서 160x160 썸네일 생성,
 *     thumbnail/<place.id>.webp 로 올리고 thumbnail_url 채우기
 *  4. 버킷에 WebP만, 500KB 이하만 올라가도록 제한 (대시보드 직접 업로드도 막힘)
 * 이미 규격에 맞는 파일은 건드리지 않는다. URL은 바뀌지 않는다 (3번 제외).
 */
import fs from "node:fs/promises";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import sharp from "sharp";

// lib/image-spec.ts 와 같은 값이어야 한다.
const SPEC = {
  main: { width: 1200, height: 600, quality: 80, maxBytes: 500 * 1024 },
  thumbnail: { width: 160, height: 160, quality: 75, maxBytes: 50 * 1024 },
};
const BUCKET = "place_img";
const BUCKET_FILE_SIZE_LIMIT = SPEC.main.maxBytes;
const MIN_QUALITY = 50;

const apply = process.argv.includes("--apply");
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY;
if (!url || !key) {
  console.error("NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY 환경변수가 필요합니다.");
  process.exit(1);
}

const supabase = createClient(url, key, { auth: { persistSession: false } });
const storage = supabase.storage.from(BUCKET);
const publicPrefix = `${url.replace(/\/$/, "")}/storage/v1/object/public/${BUCKET}/`;
const backupDir = path.resolve("backups", `place_img-${new Date().toISOString().slice(0, 10)}`);

const kb = (n) => `${(n / 1024).toFixed(0)}KB`;
const toPath = (u) => (u && u.startsWith(publicPrefix) ? decodeURIComponent(u.slice(publicPrefix.length)) : null);

async function download(objectPath) {
  const file = path.join(backupDir, objectPath);
  const cached = await fs.readFile(file).catch(() => null);
  if (cached && cached.length > 0) return cached;
  const { data, error } = await storage.download(objectPath);
  if (error) throw new Error(`download ${objectPath}: ${error.message}`);
  const buf = Buffer.from(await data.arrayBuffer());
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, buf);
  return buf;
}

async function inspect(buf) {
  const meta = await sharp(buf).metadata();
  return { format: meta.format, width: meta.width, height: meta.height, bytes: buf.length };
}

function inSpec(info, spec) {
  return info.format === "webp" && info.width === spec.width && info.height === spec.height && info.bytes <= spec.maxBytes;
}

async function encode(buf, spec) {
  for (let q = spec.quality; q >= MIN_QUALITY; q -= 5) {
    const out = await sharp(buf)
      .rotate() // EXIF 방향 반영
      .resize(spec.width, spec.height, { fit: "cover", position: "centre" })
      .webp({ quality: q })
      .toBuffer();
    if (out.length <= spec.maxBytes || q - 5 < MIN_QUALITY) return { out, quality: q };
  }
  throw new Error("unreachable");
}

async function upload(objectPath, buf, cacheControl) {
  if (!apply) return;
  const { error } = await storage.upload(objectPath, buf, { contentType: "image/webp", upsert: true, cacheControl });
  if (error) throw new Error(`upload ${objectPath}: ${error.message}`);
}

async function main() {
  console.log(apply ? "== APPLY 모드: 실제로 변경합니다 ==" : "== DRY-RUN: 변경하지 않습니다 (--apply 로 실행) ==");
  console.log(`백업 위치: ${backupDir}\n`);

  const { data: places, error } = await supabase.from("place").select("id, name, img_url, thumbnail_url");
  if (error) throw new Error(`place 조회 실패: ${error.message}`);

  // 경로별 용도 수집. 같은 파일이 대표/썸네일 양쪽으로 쓰이면 충돌로 보고 건너뛴다.
  const usage = new Map(); // path -> { kind, names: [] }
  const skipped = [];
  const conflicts = new Set();
  const addUsage = (p, kind, name) => {
    const prev = usage.get(p);
    if (prev && prev.kind !== kind) conflicts.add(p);
    usage.set(p, { kind: prev?.kind ?? kind, names: [...(prev?.names ?? []), name] });
  };
  for (const place of places) {
    const mainPath = toPath(place.img_url);
    const thumbPath = toPath(place.thumbnail_url);
    if (place.img_url && !mainPath) skipped.push(`${place.name}: img_url 이 버킷 밖 (${place.img_url})`);
    if (place.thumbnail_url && !thumbPath) skipped.push(`${place.name}: thumbnail_url 이 버킷 밖`);
    if (mainPath) addUsage(mainPath, "main", place.name);
    if (thumbPath) addUsage(thumbPath, "thumbnail", place.name);
  }
  for (const p of conflicts) {
    skipped.push(`${p}: 대표/썸네일 양쪽에서 사용 중이라 건너뜀 (${usage.get(p).names.join(", ")})`);
    usage.delete(p);
  }

  let before = 0;
  let after = 0;
  let changed = 0;
  const failures = [];

  // 1, 2. 기존 파일 규격 맞추기
  for (const [objectPath, { kind, names }] of usage) {
    try {
      const buf = await download(objectPath);
      const info = await inspect(buf);
      before += info.bytes;
      if (inSpec(info, SPEC[kind])) {
        after += info.bytes;
        continue;
      }
      const { out, quality } = await encode(buf, SPEC[kind]);
      after += out.length;
      changed += 1;
      await upload(objectPath, out, "3600");
      console.log(
        `[${kind}] ${objectPath} (${names.join(", ")}): ${info.format} ${info.width}x${info.height} ${kb(info.bytes)}` +
          ` → webp ${SPEC[kind].width}x${SPEC[kind].height} q${quality} ${kb(out.length)}`
      );
    } catch (e) {
      failures.push(`${objectPath}: ${e.message}`);
    }
  }

  // 3. 비어 있는 thumbnail_url 채우기 (대표 이미지 원본 백업에서 생성)
  const missing = places.filter((p) => !p.thumbnail_url && toPath(p.img_url) && !conflicts.has(toPath(p.img_url)));
  for (const place of missing) {
    const thumbPath = `thumbnail/${place.id}.webp`;
    try {
      const source = await download(toPath(place.img_url));
      const { out, quality } = await encode(source, SPEC.thumbnail);
      after += out.length;
      await upload(thumbPath, out, "31536000");
      if (apply) {
        const { error: updateError } = await supabase
          .from("place")
          .update({ thumbnail_url: storage.getPublicUrl(thumbPath).data.publicUrl })
          .eq("id", place.id);
        if (updateError) throw new Error(`thumbnail_url 업데이트: ${updateError.message}`);
      }
      console.log(`[new thumbnail] ${place.name} → ${thumbPath} q${quality} ${kb(out.length)}`);
    } catch (e) {
      failures.push(`${place.name} 썸네일 생성: ${e.message}`);
    }
  }

  // 4. 버킷 업로드 제한 (실패 항목이 있으면 다시 돌릴 수 있도록 마지막에)
  if (apply && failures.length === 0) {
    const { error: bucketError } = await supabase.storage.updateBucket(BUCKET, {
      public: true,
      allowedMimeTypes: ["image/webp"],
      fileSizeLimit: BUCKET_FILE_SIZE_LIMIT,
    });
    if (bucketError) failures.push(`버킷 제한 설정: ${bucketError.message}`);
    else console.log(`\n버킷 제한 적용: image/webp, ${kb(BUCKET_FILE_SIZE_LIMIT)} 이하`);
  }

  console.log(`\n규격 변환 ${changed}개, 새 썸네일 ${missing.length}개`);
  console.log(`참조 중인 파일 총 용량: ${(before / 1e6).toFixed(1)}MB → ${(after / 1e6).toFixed(1)}MB (새 썸네일 포함)`);
  if (skipped.length) console.log(`\n건너뜀 ${skipped.length}개:\n  ${skipped.join("\n  ")}`);
  if (failures.length) {
    console.log(`\n실패 ${failures.length}개:\n  ${failures.join("\n  ")}`);
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
