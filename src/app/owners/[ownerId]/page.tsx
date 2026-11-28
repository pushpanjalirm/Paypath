import { OwnerView } from "@/components/owners/owner-view";

export default async function Page({ params }: { params: Promise<{ ownerId: string }> }) {
  const { ownerId } = await params;
  return <OwnerView ownerId={Number(ownerId)} />;
}
