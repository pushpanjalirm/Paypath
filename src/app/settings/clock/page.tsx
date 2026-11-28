import { DevClock } from "@/components/dev/dev-clock";
import { PageHeader } from "@/components/page-header";

export default function Page() {
  return (
    <>
      <PageHeader title="Dev clock" description="Control time to test contact hours, one-email-per-day and missed instalments" />
      <main className="mx-auto w-full max-w-3xl p-6"><DevClock /></main>
    </>
  );
}
