#!/usr/bin/env node
/**
 * place_img 버킷을 lib/image-spec.ts 규격과 폴더 구조로 일괄 정리한다.
 *
 *   node scripts/fix-place-images.mjs            # dry-run: 백업 + 변환 결과만 출력
 *   node scripts/fix-place-images.mjs --apply    # 새 경로에 업로드, DB URL 교체, 버킷 제한 설정
 *   node scripts/fix-place-images.mjs --prune    # 어떤 장소도 참조하지 않는 파일 목록 출력 (백업 포함)
 *   node scripts/fix-place-images.mjs --prune --apply   # 그 파일들을 실제로 삭제
 *
 * 필요한 환경변수
 *   NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY   Storage 접근
 *   DATABASE_URL 또는 SUPABASE_ACCESS_TOKEN          place 테이블 접근
 *     (public 스키마는 API 키로 열려 있지 않아서 앱처럼 DB에 직접 붙거나 Management API를 쓴다)
 * 원본은 backups/place_img-<날짜>/ 에 그대로 저장된다 (이미 받은 파일은 다시 받지 않음).
 *
 * 정리 후 구조 (장소마다 정확히 두 장)
 *   place.img_url       → places/<place.id>.webp     1200x600 WebP (2:1 중앙 크롭)
 *   place.thumbnail_url → thumbnail/<place.id>.webp  160x160 WebP
 *
 * 기존 파일은 덮어쓰지 않고 새 경로에 올린 뒤 DB의 URL을 바꾼다. URL이 바뀌므로 CDN·브라우저에
 * 남아 있는 옛 대용량 캐시가 다시 쓰이지 않는다. 옛 파일은 --prune 으로 따로 지운다.
 * 이미 올바른 폴더에 규격대로 있는 파일(관리자 화면으로 올린 사진)은 건드리지 않는다.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import sharp from "sharp";
import pg from "pg";

// lib/image-spec.ts 와 같은 값이어야 한다.
const SPEC = {
  main: { folder: "places", width: 1200, height: 600, quality: 80, maxBytes: 500 * 1024 },
  thumbnail: { folder: "thumbnail", width: 160, height: 160, quality: 75, maxBytes: 50 * 1024 },
};
const BUCKET = "place_img";
const BUCKET_FILE_SIZE_LIMIT = SPEC.main.maxBytes;
const MIN_QUALITY = 40;
const CACHE_CONTROL = "31536000";

const apply = process.argv.includes("--apply");
const prune = process.argv.includes("--prune");
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY;
if (!url || !key) {
  console.error("NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY 환경변수가 필요합니다.");
  process.exit(1);
}

const databaseUrl = process.env.DATABASE_URL;
const accessToken = process.env.SUPABASE_ACCESS_TOKEN;
if (!databaseUrl && !accessToken) {
  console.error("DATABASE_URL 또는 SUPABASE_ACCESS_TOKEN 환경변수가 필요합니다.");
  process.exit(1);
}
const pool = databaseUrl ? new pg.Pool({ connectionString: databaseUrl, max: 1 }) : null;
const projectRef = new URL(url).hostname.split(".")[0];
const lit = (value) => `'${String(value).replace(/'/g, "''")}'`;

/** SQL 한 문장을 실행하고 행 배열을 돌려준다. */
async function sql(query) {
  if (pool) return (await pool.query(query)).rows;
  const res = await fetch(`https://api.supabase.com/v1/projects/${projectRef}/database/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
  });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.json();
}

const supabase = createClient(url, key, { auth: { persistSession: false } });
const storage = supabase.storage.from(BUCKET);
const publicPrefix = `${url.replace(/\/$/, "")}/storage/v1/object/public/${BUCKET}/`;
const backupDir = path.resolve("backups", `place_img-${new Date().toISOString().slice(0, 10)}`);

const kb = (n) => `${(n / 1024).toFixed(0)}KB`;
const toPath = (u) => (u && u.startsWith(publicPrefix) ? decodeURIComponent(u.slice(publicPrefix.length)) : null);
const toUrl = (objectPath) => storage.getPublicUrl(objectPath).data.publicUrl;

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

const describe = (info) => `${info.format} ${info.width}x${info.height} ${kb(info.bytes)}`;

function inSpec(info, spec) {
  return info.format === "webp" && info.width === spec.width && info.height === spec.height && info.bytes <= spec.maxBytes;
}

async function encode(buf, spec) {
  for (let q = spec.quality; q >= MIN_QUALITY; q -= 10) {
    const out = await sharp(buf)
      .rotate() // EXIF 방향 반영
      .resize(spec.width, spec.height, { fit: "cover", position: "centre" })
      .webp({ quality: q })
      .toBuffer();
    if (out.length <= spec.maxBytes) return { out, quality: q };
  }
  throw new Error(`${kb(spec.maxBytes)} 이하로 줄일 수 없음`);
}

async function fetchPlaces() {
  return sql("select id, name, img_url, thumbnail_url from public.place order by name");
}

/** 한 장소의 한 종류(main/thumbnail)를 규격에 맞춘다. 바꿀 게 없으면 null, 있으면 새 URL. */
async function fixOne(place, kind, sourcePath, currentPath, log) {
  const spec = SPEC[kind];
  const source = await download(sourcePath);
  const info = await inspect(source);

  // 이미 올바른 폴더에 규격대로 있으면 그대로 둔다.
  if (currentPath === sourcePath && currentPath.startsWith(`${spec.folder}/`) && inSpec(info, spec)) {
    return { url: null, before: info.bytes, after: info.bytes };
  }

  const { out, quality } = await encode(source, spec);
  const target = `${spec.folder}/${place.id}.webp`;
  if (apply) {
    const { error } = await storage.upload(target, out, { contentType: "image/webp", upsert: true, cacheControl: CACHE_CONTROL });
    if (error) throw new Error(`upload ${target}: ${error.message}`);
  }
  log(`[${kind}] ${place.name}: ${sourcePath} (${describe(info)}) → ${target} q${quality} ${kb(out.length)}`);
  return { url: toUrl(target), before: currentPath === sourcePath ? info.bytes : 0, after: out.length };
}

async function fixAll() {
  const places = await fetchPlaces();
  let before = 0;
  let after = 0;
  let changed = 0;
  const skipped = [];
  const failures = [];

  for (const place of places) {
    const mainPath = toPath(place.img_url);
    const thumbPath = toPath(place.thumbnail_url);
    if (!mainPath) {
      skipped.push(`${place.name}: ${place.img_url ? `img_url 이 버킷 밖 (${place.img_url})` : "사진 없음"}`);
      continue;
    }
    try {
      const lines = [];
      const main = await fixOne(place, "main", mainPath, mainPath, (l) => lines.push(l));

      // 썸네일 원본: 기존 썸네일이 충분히 크면 그것(관리자가 고른 구도 유지), 아니면 대표 원본.
      let thumbSource = mainPath;
      if (thumbPath && thumbPath !== mainPath) {
        const thumbInfo = await inspect(await download(thumbPath));
        if (Math.min(thumbInfo.width, thumbInfo.height) >= SPEC.thumbnail.width) thumbSource = thumbPath;
        else before += thumbInfo.bytes;
      }
      const thumb = await fixOne(place, "thumbnail", thumbSource, thumbPath, (l) => lines.push(l));

      before += main.before + thumb.before;
      after += main.after + thumb.after;
      if (!main.url && !thumb.url) continue;

      if (apply) {
        const sets = [];
        if (main.url) sets.push(`img_url = ${lit(main.url)}`);
        if (thumb.url) sets.push(`thumbnail_url = ${lit(thumb.url)}`);
        await sql(`update public.place set ${sets.join(", ")} where id = ${lit(place.id)}`);
      }
      changed += 1;
      console.log(lines.join("\n"));
    } catch (e) {
      failures.push(`${place.name}: ${e.message}`);
    }
  }

  // 버킷 업로드 제한 (실패 항목이 있으면 다시 돌릴 수 있도록 전부 성공했을 때만)
  if (apply && failures.length === 0) {
    const { error } = await supabase.storage.updateBucket(BUCKET, {
      public: true,
      allowedMimeTypes: ["image/webp"],
      fileSizeLimit: BUCKET_FILE_SIZE_LIMIT,
    });
    if (error) failures.push(`버킷 제한 설정: ${error.message}`);
    else console.log(`\n버킷 제한 적용: image/webp, ${kb(BUCKET_FILE_SIZE_LIMIT)} 이하`);
  }

  console.log(`\n장소 ${places.length}곳 중 ${changed}곳 변환${apply ? "" : " 예정"}`);
  console.log(`장소가 참조하는 파일 총 용량: ${(before / 1e6).toFixed(1)}MB → ${(after / 1e6).toFixed(1)}MB`);
  if (skipped.length) console.log(`\n건너뜀 ${skipped.length}개:\n  ${skipped.join("\n  ")}`);
  return failures;
}

async function listAll() {
  const files = [];
  const walk = async (folder) => {
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await storage.list(folder, { limit: 1000, offset });
      if (error) throw new Error(`list ${folder || "/"}: ${error.message}`);
      for (const entry of data) {
        const full = folder ? `${folder}/${entry.name}` : entry.name;
        if (entry.id === null) await walk(full);
        else files.push({ path: full, bytes: entry.metadata?.size ?? 0 });
      }
      if (data.length < 1000) break;
    }
  };
  await walk("");
  return files;
}

async function pruneUnused() {
  const places = await fetchPlaces();
  const used = new Set(places.flatMap((p) => [toPath(p.img_url), toPath(p.thumbnail_url)]).filter(Boolean));
  const unused = (await listAll()).filter((f) => !used.has(f.path));
  const failures = [];

  // 지우기 전에 전부 백업한다.
  for (const f of unused) {
    try {
      await download(f.path);
    } catch (e) {
      failures.push(e.message);
    }
  }
  const total = unused.reduce((sum, f) => sum + f.bytes, 0);
  for (const f of unused) console.log(`[unused] ${f.path} ${kb(f.bytes)}`);
  console.log(`\n참조되지 않는 파일 ${unused.length}개, ${(total / 1e6).toFixed(1)}MB`);

  if (apply && failures.length === 0 && unused.length > 0) {
    const { error } = await storage.remove(unused.map((f) => f.path));
    if (error) failures.push(`삭제: ${error.message}`);
    else console.log("삭제 완료");
  }
  return failures;
}

async function main() {
  console.log(apply ? "== APPLY 모드: 실제로 변경합니다 ==" : "== DRY-RUN: 변경하지 않습니다 (--apply 로 실행) ==");
  console.log(`백업 위치: ${backupDir}\n`);

  const failures = await (prune ? pruneUnused() : fixAll()).finally(() => pool?.end());
  if (failures.length) {
    console.log(`\n실패 ${failures.length}개:\n  ${failures.join("\n  ")}`);
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
