import { PageHeader } from "@/components/page-header";
import { UnmatchedReplies } from "@/components/replies/unmatched-replies";

export default function Page() {
  return (
    <>
      <PageHeader title="Unmatched replies" description="Replies we couldn't tie to an owner. Attach each to the right person." />
      <main className="mx-auto w-full max-w-4xl p-6"><UnmatchedReplies /></main>
    </>
  );
}
