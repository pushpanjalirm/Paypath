import { OwnersTable } from "@/components/owners/owners-table";
import { PageHeader } from "@/components/page-header";

export default function Page() {
  return (
    <>
      <PageHeader title="Owners" description="Everyone who owes a service charge" />
      <main className="w-full p-6">
        <OwnersTable />
      </main>
    </>
  );
}
