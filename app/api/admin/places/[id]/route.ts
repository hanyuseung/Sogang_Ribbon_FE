import { NextResponse } from "next/server";
import { revalidatePath, revalidateTag } from "next/cache";
import { getAdminUserId } from "@/lib/admin-auth";
import { parsePlaceInput } from "@/lib/place-input";
import { isPlaceImageUrl, removeUnusedPlaceImages } from "@/lib/place-image-storage";
import { deletePlace, getPlaceByIdFresh, updatePlace } from "@/services/place";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const adminId = await getAdminUserId(req);
  if (!adminId) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { id } = await params;
  const place = await getPlaceByIdFresh(id);
  if (!place) return NextResponse.json({ error: "Not found" }, { status: 404 });

  return NextResponse.json(place);
}

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const adminId = await getAdminUserId(req);
  if (!adminId) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const body: unknown = await req.json().catch(() => null);
  const input = parsePlaceInput(body);
  if (!input) {
    return NextResponse.json({ error: "name is required" }, { status: 400 });
  }
  if (!isPlaceImageUrl(input.img_url) || !isPlaceImageUrl(input.thumbnail_url)) {
    return NextResponse.json({ error: "invalid image url" }, { status: 400 });
  }

  const { id } = await params;
  const previous = await getPlaceByIdFresh(id);
  const place = await updatePlace(id, input);
  if (!previous || !place) return NextResponse.json({ error: "Not found" }, { status: 404 });

  revalidateTag("places", { expire: 0 });
  // 어워드 페이지는 빌드 때 만들어 둔 정적 페이지라 따로 갱신해야 옛 사진 URL이 남지 않는다
  revalidatePath("/award");
  // 사진을 바꿨으면 예전 파일은 버킷에서 지운다
  await removeUnusedPlaceImages([previous.img_url, previous.thumbnail_url]);

  return NextResponse.json(place);
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const adminId = await getAdminUserId(req);
  if (!adminId) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { id } = await params;
  const previous = await getPlaceByIdFresh(id);
  const deleted = await deletePlace(id);
  if (!previous || !deleted) return NextResponse.json({ error: "Not found" }, { status: 404 });

  revalidateTag("places", { expire: 0 });
  // 어워드 페이지는 빌드 때 만들어 둔 정적 페이지라 따로 갱신해야 옛 사진 URL이 남지 않는다
  revalidatePath("/award");
  await removeUnusedPlaceImages([previous.img_url, previous.thumbnail_url]);

  return NextResponse.json({ deleted: true });
}
