# 장소 이미지 규격과 업로드 규칙

## 구조 (`lib/image-spec.ts`)

장소 하나는 항상 사진 두 장을 가진다. 둘 다 관리자가 올린 원본 한 장에서 자동으로 만들어진다.

| 종류 | 컬럼 | 버킷 경로 | 크기 | 포맷 | 용량 상한 | 쓰이는 곳 |
|---|---|---|---|---|---|---|
| 대표 이미지 | `place.img_url` | `places/<id>.webp` | **1200×600 고정 (2:1)** | WebP q80 | 500KB | 메인 배너, 어워드 카드, 상세 페이지, 가챠 결과 |
| 썸네일 | `place.thumbnail_url` | `thumbnail/<id>.webp` | **160×160 고정 (1:1)** | WebP q75 | 50KB | 목록 카드 |

- 메인 배너와 어워드 사진은 별도 이미지가 아니라 장소의 대표 이미지(`img_url`)를 그대로 쓴다.
- 최종 인코딩은 항상 서버가 한다 (`lib/place-image-storage.ts`, sharp). 브라우저가 어떤 포맷을 보내든
  버킷에는 규격 WebP만 들어간다. 용량이 상한을 넘으면 품질을 낮춰 다시 인코딩한다.
- 장소 저장 API는 `place_img` 버킷의 URL만 `img_url`·`thumbnail_url`로 받는다.
- 사진을 바꾸거나 장소를 지우면 예전 파일은 버킷에서 자동으로 지워진다.
- 버킷(`place_img`)은 `image/webp`, 500KB 이하만 받도록 제한한다. 대시보드에서 직접 올려도 큰 파일은 막힌다.

### 정리 전 구조 (2026-12 기준, 참고)

- 대표 이미지가 `award-2/`(70곳)와 `thumbnail/`(23곳) 폴더에 섞여 있었다.
- `thumbnail/` 폴더의 23곳은 대시보드로 직접 올린 13–30MB 원본(합계 218MB)이 `img_url`에 들어가 있고
  `thumbnail_url`은 비어 있었다. 목록 카드는 썸네일이 없으면 대표 이미지를 쓰기 때문에, 목록을 열 때마다
  이 원본들을 그대로 내려받았다. 이것이 Cached Egress 쿼터 초과의 직접 원인이다.

## 관리자 업로드 방법

1. **사진은 반드시 관리자 화면(`/admin/places`)에서만 올린다.** Supabase 대시보드에서 직접 올리지 않는다.
2. 원본 사진 한 장을 고른다. JPG·PNG·WebP, 30MB 이하. 가로 사진, 가로 1200px 이상을 권장한다.
   - 아이폰 HEIC는 받지 않는다. JPG로 내보내서 올린다.
3. 대표 이미지(2:1)와 썸네일(1:1)에 보일 영역을 드래그와 확대로 맞춘다. 건드리지 않으면 가운데가 쓰인다.
   - 선택 영역이 출력 크기보다 작으면 흐려질 수 있다는 경고가 뜬다. 더 큰 원본을 쓰거나 덜 확대한다.
4. 저장한다. 폴더, 파일명, 포맷, 용량은 신경 쓰지 않아도 된다. 원본은 업로드되지 않는다.
5. 기존 사진을 다시 자르려면 원본 사진을 다시 선택해야 한다. 서버에는 변환본만 있다.

## 기존 이미지 일괄 정리 (`scripts/fix-place-images.mjs`)

Supabase 쿼터가 풀린 뒤(2026-12-23 결제 주기 리셋) 실행한다.

```bash
export NEXT_PUBLIC_SUPABASE_URL=https://pntakdjvajoqvljmqwem.supabase.co
export SUPABASE_SECRET_KEY=...   # supabase projects api-keys --reveal 로 확인하는 secret 키
export DATABASE_URL=...          # 앱과 같은 값. 없으면 SUPABASE_ACCESS_TOKEN(~/.supabase/access-token)으로 대신한다

npm run images:fix                        # 1. dry-run: 원본 백업 + 변환 결과만 출력
npm run images:fix -- --apply             # 2. 새 경로에 업로드, DB URL 교체, 버킷 제한
# 사이트에서 사진이 정상인지 확인한 뒤
npm run images:fix -- --prune             # 3. 참조되지 않는 옛 파일 목록 (백업 포함)
npm run images:fix -- --prune --apply     # 4. 옛 파일 삭제
```

- 원본은 `backups/place_img-<날짜>/`에 저장된다 (git 제외). 다시 실행하면 백업을 재사용한다.
- 모든 장소의 사진을 `places/<place.id>.webp`, `thumbnail/<place.id>.webp`로 다시 만들고 DB의 URL을 바꾼다.
  기존 파일을 덮어쓰지 않으므로 CDN·브라우저에 남은 옛 대용량 캐시가 다시 쓰이지 않는다.
- 썸네일은 기존 썸네일이 160px 이상이면 그것으로, 아니면 대표 원본의 가운데로 만든다.
- 관리자 화면으로 올려 이미 규격에 맞는 사진은 건드리지 않는다. 여러 번 실행해도 안전하다.
- 실패가 하나도 없을 때만 마지막에 버킷 제한을 건다.
- 사이트는 장소 목록을 5분간 캐시하므로 `--apply` 후 새 URL이 보이기까지 최대 5분이 걸린다.
  `--prune --apply`는 그 뒤에 실행한다.
- **순서 주의: 이 브랜치의 코드를 먼저 배포한 뒤 `--apply`를 실행한다.** 버킷 제한(500KB, WebP만)이 걸리면
  예전 관리자 폼의 업로드는 실패할 수 있다.
- 자동 정리는 가운데 크롭이다. 구도가 어색한 장소는 관리자 화면에서 원본을 다시 올려 크롭을 맞춘다.
