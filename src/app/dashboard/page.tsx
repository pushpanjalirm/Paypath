import { Dashboard } from "@/components/dashboard";
import { PageHeader } from "@/components/page-header";

export default function Home() {
  return (
    <>
      <PageHeader title="Today" description="What needs attention" />
      <main className="mx-auto w-full max-w-6xl p-6"><Dashboard /></main>
    </>
  );
}
