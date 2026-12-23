/**
 * place_img 버킷 이미지 규격 (단일 기준).
 *
 * 장소 하나는 항상 사진 두 장을 가진다. 둘 다 관리자가 올린 원본 한 장에서 만들어진다.
 * - main: place.img_url → places/<uuid>.webp
 *         메인 배너, 어워드 카드, 상세 페이지, 가챠 결과가 모두 이 한 장을 쓴다.
 *         화면이 전부 약 2:1 가로 영역에 object-cover로 표시되므로 2:1로 고정한다.
 * - thumbnail: place.thumbnail_url → thumbnail/<uuid>.webp
 *         목록 카드(64×64 표시, 2x 이상 대응)에서 쓴다.
 *
 * 최종 인코딩은 항상 서버(lib/place-image-storage.ts)가 한다. 브라우저가 무엇을 보내든
 * 버킷에는 이 규격의 WebP만 들어간다.
 * 일괄 정리 스크립트(scripts/fix-place-images.mjs) 상단에도 같은 값이 있으니 함께 바꾼다.
 */
export const IMAGE_SPEC = {
  main: {
    folder: "places",
    width: 1200,
    height: 600,
    quality: 0.8,
    maxBytes: 500 * 1024,
  },
  thumbnail: {
    folder: "thumbnail",
    width: 160,
    height: 160,
    quality: 0.75,
    maxBytes: 50 * 1024,
  },
} as const;

export type ImageKind = keyof typeof IMAGE_SPEC;

/** 관리자 폼에서 받는 원본 파일 상한 (브라우저에서 줄이기 전). */
export const MAX_SOURCE_BYTES = 30 * 1024 * 1024;

/** 업로드 API가 받는 파일 하나의 상한 (브라우저에서 줄인 뒤). */
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;

export const PLACE_IMAGE_BUCKET = "place_img";
