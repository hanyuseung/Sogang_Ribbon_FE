/**
 * place_img 버킷 이미지 규격 (단일 기준).
 *
 * - main: place.img_url. 메인 배너, 어워드 카드, 상세 페이지, 가챠 결과가 모두 이 한 장을 쓴다.
 *         화면이 전부 약 2:1 가로 영역에 object-cover로 표시되므로 업로드 시 2:1로 고정한다.
 * - thumbnail: place.thumbnail_url. 목록 카드(64×64 표시, 2x 이상 대응)에서 쓴다.
 *
 * 클라이언트 변환(lib/image-webp.ts), 업로드 API 검증(app/api/admin/upload),
 * 일괄 정리 스크립트(scripts/fix-place-images.mjs)가 모두 이 값을 따른다.
 * 값을 바꾸면 스크립트 상단의 같은 상수도 함께 바꿔야 한다.
 */
export const IMAGE_SPEC = {
  main: {
    width: 1200,
    height: 600,
    quality: 0.8,
    maxBytes: 500 * 1024,
  },
  thumbnail: {
    width: 160,
    height: 160,
    quality: 0.75,
    maxBytes: 50 * 1024,
  },
} as const;

export type ImageKind = keyof typeof IMAGE_SPEC;

/** 관리자 폼에서 받는 원본 파일 상한 (변환 전). */
export const MAX_SOURCE_BYTES = 30 * 1024 * 1024;

export const PLACE_IMAGE_BUCKET = "place_img";
