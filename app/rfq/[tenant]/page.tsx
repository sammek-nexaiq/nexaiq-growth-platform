import { notFound } from "next/navigation";
import { turnstileSiteKey } from "@/lib/connectors/turnstile";
import { sql } from "@/lib/db";
import { intakeLimits } from "@/lib/intake/submit";
import { IntakeFormView } from "./form";

type Cfg = { name?: string; description?: string; range_catalogue?: { id: string; name: string }[]; intake?: { response_time_text?: string } };

/** Public two-door intake (BUILD_PACK §4.3). Only public tenant facts are read here. */
export default async function RfqPage({ params, searchParams }: PageProps<"/rfq/[tenant]">) {
  const { tenant } = await params;
  const q = await searchParams;
  const [t] = await sql()<{ name: string; config: Cfg }[]>`select name, config from tenants where slug = ${tenant}`;
  if (!t) notFound();
  const catalogue = (t.config.range_catalogue ?? []).filter((p) => p.name && !/^TO_/.test(p.id));
  const limits = intakeLimits(t.config);
  const responseTime = t.config.intake?.response_time_text && !/^TO_/.test(t.config.intake.response_time_text) ? t.config.intake.response_time_text : "within 2 working days";
  return (
    <main className="mx-auto max-w-2xl px-4 py-10 sm:px-6">
      <h1 className="text-xl font-semibold">Request a quote from {t.config.name ?? t.name}</h1>
      <p className="mt-2 text-sm text-zinc-600">
        Tell us what you need. Choose one of our products, or send your own design. We reply {responseTime}.
      </p>
      <IntakeFormView
        slug={tenant}
        token={typeof q.t === "string" ? q.t : ""}
        catalogue={catalogue.map((p) => p.name)}
        maxFiles={limits.maxFiles}
        maxFileMb={limits.maxFileMb}
        siteKey={turnstileSiteKey()}
        responseTime={responseTime}
      />
    </main>
  );
}
