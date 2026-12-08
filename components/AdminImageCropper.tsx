"use client";

import { useState } from "react";
import Cropper, { type Area } from "react-easy-crop";

type Props = {
  src: string;
  /** 가로/세로 비율 (예: 2, 1) */
  aspect: number;
  title: string;
  description: string;
  /** 최종 저장 가로 픽셀. 선택 영역이 이보다 작으면 흐려질 수 있다고 알린다. */
  outputWidth: number;
  disabled?: boolean;
  onChange: (area: Area) => void;
};

export default function AdminImageCropper({
  src,
  aspect,
  title,
  description,
  outputWidth,
  disabled,
  onChange,
}: Props) {
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [areaWidth, setAreaWidth] = useState<number | null>(null);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-bold text-[#2b1b22]">{title}</span>
        <span className="text-[11px] text-[#7a5965]">{description}</span>
      </div>

      <div
        className={`relative w-full overflow-hidden rounded-xl border border-[#f3d5df] bg-[#2b1b22] ${
          aspect >= 1.5 ? "h-[220px]" : "h-[260px]"
        } ${disabled ? "pointer-events-none opacity-60" : ""}`}
      >
        <Cropper
          image={src}
          aspect={aspect}
          crop={crop}
          zoom={zoom}
          minZoom={1}
          maxZoom={4}
          showGrid
          zoomWithScroll={false}
          onCropChange={setCrop}
          onZoomChange={setZoom}
          onCropComplete={(_, areaPixels) => {
            setAreaWidth(Math.round(areaPixels.width));
            onChange(areaPixels);
          }}
        />
      </div>

      <label className="flex items-center gap-3 text-[11px] text-[#7a5965]">
        확대
        <input
          type="range"
          min={1}
          max={4}
          step={0.01}
          value={zoom}
          disabled={disabled}
          onChange={(e) => setZoom(Number(e.target.value))}
          className="flex-1 accent-[#d6336c]"
          aria-label={`${title} 확대`}
        />
      </label>

      {areaWidth !== null && areaWidth < outputWidth && (
        <p className="text-[11px] text-[#d9480f]">
          선택한 영역이 원본에서 {areaWidth}px라 {outputWidth}px로 늘리면 조금 흐려질 수 있어요.
        </p>
      )}
    </div>
  );
}
