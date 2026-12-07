import { z } from "zod";

/**
 * Two-door intake form (BUILD_PACK §4.3). Shared by the public page (client
 * checks) and the server (the real check). Everything here is untrusted input.
 */
const text = (max: number) => z.string().trim().max(max);
const optText = (max: number) => text(max).optional().transform((v) => (v ? v : undefined));
const qty = z.union([z.literal(""), z.coerce.number().int().min(1).max(1_000_000_000)]).optional().transform((v) => (v === "" ? undefined : v));
const sterile = z.enum(["yes", "no", "unknown"]).default("unknown");

export const commonFields = z.object({
  name: text(120).min(1, "Your name is required"),
  company: text(160).min(1, "Company is required"),
  email: z.string().trim().toLowerCase().email("A valid work email is required").max(200),
  country: text(60).min(2, "Country is required"),
  heard: optText(120),
  notes: optText(2000),
  /** Honeypot: people never fill it. */
  website: z.string().max(0).optional().default(""),
});

export const rangeFields = commonFields.extend({
  door: z.literal("range"),
  product: text(200).min(1, "Choose or describe a product"),
  quantity: qty,
  branding: z.enum(["buyer", "plain"]).default("buyer"),
  packaging: optText(200),
  sterile,
  sterilisation_method: optText(100),
  target_date: optText(40),
  target_price: optText(60),
});

export const designFields = commonFields.extend({
  door: z.literal("design"),
  material: optText(200),
  quantity_per_year: qty,
  quantity_first_order: qty,
  sterile,
  packaging: optText(200),
  device_class: optText(40),
  target_price: optText(60),
  timeline: optText(100),
});

export const intakeForm = z.discriminatedUnion("door", [rangeFields, designFields]);
export type IntakeForm = z.infer<typeof intakeForm>;

export const ALLOWED_EXT = ["pdf", "dwg", "dxf", "step", "stp", "igs", "iges", "stl", "png", "jpg", "jpeg", "webp", "gif", "heic", "doc", "docx", "xls", "xlsx"];

export const fileDecl = z.object({
  name: z.string().trim().min(1).max(200).refine((n) => ALLOWED_EXT.includes(n.split(".").pop()?.toLowerCase() ?? ""), "File type not accepted"),
  mime: z.string().max(120).default("application/octet-stream"),
  bytes: z.number().int().min(1),
});
export type FileDecl = z.infer<typeof fileDecl>;
