"use client";

import Script from "next/script";
import { useRef, useState } from "react";
import { ALLOWED_EXT } from "@/lib/intake/form";

const CHUNK = 3 * 1024 * 1024;

declare global {
  interface Window {
    turnstile?: { render: (el: HTMLElement, opts: { sitekey: string; callback: (t: string) => void; "expired-callback"?: () => void }) => string; reset: (id?: string) => void };
  }
}

type Props = { slug: string; token: string; catalogue: string[]; maxFiles: number; maxFileMb: number; siteKey: string; responseTime: string };

const input = "mt-1 w-full rounded-md border border-zinc-300 px-3 py-2 text-base sm:text-sm";
const label = "block text-sm font-medium text-zinc-800";

function Field({ name, title, issues, children }: { name: string; title: string; issues: Record<string, string>; children: React.ReactNode }) {
  return (
    <label className={label}>
      {title}
      {children}
      {issues[name] && <span className="mt-1 block text-xs text-red-700">{issues[name]}</span>}
    </label>
  );
}

/** Two doors, one form. Files go up in 3 MB chunks after the form is accepted. */
export function IntakeFormView(p: Props) {
  const [door, setDoor] = useState<"range" | "design">(p.catalogue.length ? "range" : "design");
  const [files, setFiles] = useState<File[]>([]);
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [done, setDone] = useState(false);
  const turnstileToken = useRef("");
  const widget = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | undefined>(undefined);

  const renderTurnstile = () => {
    if (widget.current && window.turnstile && !widgetId.current) {
      widgetId.current = window.turnstile.render(widget.current, { sitekey: p.siteKey, callback: (t) => (turnstileToken.current = t), "expired-callback": () => (turnstileToken.current = "") });
    }
  };

  function pickFiles(list: FileList | null) {
    const chosen = Array.from(list ?? []);
    const err = chosen.length > p.maxFiles ? `At most ${p.maxFiles} files.` : chosen.find((f) => f.size > p.maxFileMb * 1024 * 1024) ? `Each file can be at most ${p.maxFileMb} MB.` : "";
    setError(err);
    setFiles(err ? [] : chosen);
  }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    setIssues({});
    const fd = new FormData(e.currentTarget);
    const form = Object.fromEntries([...fd.entries()].filter(([k, v]) => typeof v === "string" && k !== "files"));
    form.door = door;
    setBusy("Sending your request…");
    try {
      const start = await fetch(`/rfq/${p.slug}/api/start`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ form, token: p.token || null, turnstile: turnstileToken.current, files: files.map((f) => ({ name: f.name, mime: f.type || "application/octet-stream", bytes: f.size })) }),
      }).then((r) => r.json());
      if (!start.ok) {
        setIssues(start.issues ?? {});
        setError(start.error ?? "Something went wrong.");
        window.turnstile?.reset(widgetId.current);
        turnstileToken.current = "";
        return;
      }
      for (const [i, f] of files.entries()) {
        const slot = start.files[i];
        for (let offset = 0; offset < f.size; offset += CHUNK) {
          setBusy(`Uploading ${f.name} (${Math.min(100, Math.round(((offset + CHUNK) / f.size) * 100))}%)…`);
          const body = f.slice(offset, offset + CHUNK);
          let ok = false;
          for (let attempt = 0; attempt < 3 && !ok; attempt++) {
            const r = await fetch(`/rfq/${p.slug}/api/upload`, {
              method: "POST",
              headers: { "x-intake": start.intakeId, "x-upload-secret": start.uploadSecret, "x-file": slot.id, "x-offset": String(offset), "content-type": "application/octet-stream" },
              body,
            }).catch(() => null);
            ok = !!r?.ok;
          }
          if (!ok) throw new Error(`Upload of ${f.name} failed. Please try again.`);
        }
      }
      setBusy("Finishing…");
      const fin = await fetch(`/rfq/${p.slug}/api/finish`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ intakeId: start.intakeId, secret: start.uploadSecret }) }).then((r) => r.json());
      if (!fin.ok) throw new Error(fin.error ?? "Could not finish the request.");
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy("");
    }
  }

  if (done) {
    return (
      <div className="mt-8 rounded-lg border border-emerald-200 bg-emerald-50 p-6 text-sm text-emerald-900" data-testid="intake-done">
        Thank you. We have your request and will reply {p.responseTime}. A confirmation is on its way to your email.
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="mt-8 space-y-6" noValidate>
      <Script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" strategy="afterInteractive" onReady={renderTurnstile} />
      <div className="grid grid-cols-2 gap-2" role="tablist">
        {(["range", "design"] as const).map((d) => (
          <button
            key={d}
            type="button"
            role="tab"
            aria-selected={door === d}
            onClick={() => setDoor(d)}
            className={`rounded-md border px-3 py-3 text-sm font-medium ${door === d ? "border-zinc-900 bg-zinc-900 text-white" : "border-zinc-300 bg-white"}`}
          >
            {d === "range" ? "One of your products" : "Our own design"}
          </button>
        ))}
      </div>

      {door === "range" ? (
        <fieldset className="space-y-4">
          <Field name="product" title="Product" issues={issues}>
            {p.catalogue.length ? (
              <select name="product" className={input} required defaultValue="">
                <option value="" disabled>Choose a product</option>
                {p.catalogue.map((c) => <option key={c}>{c}</option>)}
                <option value="Other (see notes)">Other (see notes)</option>
              </select>
            ) : (
              <input name="product" className={input} placeholder="e.g. single-use vaginal speculum, medium" required />
            )}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field name="quantity" title="Quantity" issues={issues}><input name="quantity" inputMode="numeric" className={input} /></Field>
            <Field name="branding" title="Branding" issues={issues}>
              <select name="branding" className={input} defaultValue="buyer"><option value="buyer">Your brand</option><option value="plain">Plain</option></select>
            </Field>
            <Field name="packaging" title="Packaging" issues={issues}><input name="packaging" className={input} placeholder="e.g. individual peel pouch" /></Field>
            <Field name="sterile" title="Sterile?" issues={issues}>
              <select name="sterile" className={input} defaultValue="unknown"><option value="yes">Yes</option><option value="no">No</option><option value="unknown">Not sure</option></select>
            </Field>
            <Field name="sterilisation_method" title="Sterilisation method" issues={issues}><input name="sterilisation_method" className={input} placeholder="e.g. EtO" /></Field>
            <Field name="target_date" title="Target date" issues={issues}><input name="target_date" className={input} placeholder="e.g. Q2 2027" /></Field>
            <Field name="target_price" title="Target price (optional)" issues={issues}><input name="target_price" className={input} /></Field>
          </div>
        </fieldset>
      ) : (
        <fieldset className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field name="material" title="Material" issues={issues}><input name="material" className={input} placeholder="e.g. medical-grade silicone" /></Field>
            <Field name="device_class" title="Regulatory class, if known" issues={issues}><input name="device_class" className={input} placeholder="e.g. Class II" /></Field>
            <Field name="quantity_per_year" title="Quantity per year" issues={issues}><input name="quantity_per_year" inputMode="numeric" className={input} /></Field>
            <Field name="quantity_first_order" title="First order quantity" issues={issues}><input name="quantity_first_order" inputMode="numeric" className={input} /></Field>
            <Field name="sterile" title="Sterile?" issues={issues}>
              <select name="sterile" className={input} defaultValue="unknown"><option value="yes">Yes</option><option value="no">No</option><option value="unknown">Not sure</option></select>
            </Field>
            <Field name="packaging" title="Packaging" issues={issues}><input name="packaging" className={input} /></Field>
            <Field name="target_price" title="Target price (optional)" issues={issues}><input name="target_price" className={input} /></Field>
            <Field name="timeline" title="Timeline" issues={issues}><input name="timeline" className={input} placeholder="e.g. samples by March" /></Field>
          </div>
        </fieldset>
      )}

      <label className={label}>
        {door === "design" ? "Drawings and specifications" : "Files (optional)"}
        <input
          type="file"
          name="files"
          multiple
          accept={ALLOWED_EXT.map((e) => `.${e}`).join(",")}
          onChange={(e) => pickFiles(e.target.files)}
          className="mt-1 block w-full text-sm"
          data-testid="files"
        />
        <span className="mt-1 block text-xs text-zinc-500">PDF, DWG, STEP, images and office files. Up to {p.maxFiles} files, {p.maxFileMb} MB each.</span>
      </label>

      <fieldset className="grid gap-4 border-t border-zinc-200 pt-6 sm:grid-cols-2">
        <Field name="name" title="Your name" issues={issues}><input name="name" className={input} autoComplete="name" required /></Field>
        <Field name="company" title="Company" issues={issues}><input name="company" className={input} autoComplete="organization" required /></Field>
        <Field name="email" title="Work email" issues={issues}><input name="email" type="email" className={input} autoComplete="email" required /></Field>
        <Field name="country" title="Country" issues={issues}><input name="country" className={input} autoComplete="country-name" required /></Field>
        <Field name="heard" title="How did you hear about us?" issues={issues}>
          <input name="heard" className={input} defaultValue={p.token ? "Your email" : ""} />
        </Field>
        <div className="hidden" aria-hidden="true">
          <input name="website" tabIndex={-1} autoComplete="off" />
        </div>
      </fieldset>
      <Field name="notes" title="Anything else" issues={issues}><textarea name="notes" rows={4} className={input} /></Field>

      <div ref={widget} />
      {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
      <button disabled={!!busy} className="w-full rounded-md bg-zinc-900 px-4 py-3 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-60 sm:w-auto">
        {busy || "Send request"}
      </button>
    </form>
  );
}
