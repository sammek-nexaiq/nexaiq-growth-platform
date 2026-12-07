# openFDA fields used (confirmed live, 2026-12-07)

Confirmed against `https://api.fda.gov/device/*` with MediTEC's 18 product codes (no API key; set `OPENFDA_API_KEY` for higher daily limits). Code: `lib/connectors/openfda.ts`, `lib/discovery/ingest.ts`, `lib/discovery/resolve.ts`.

## Query syntax

- Search several codes with an OR list of quoted values: `product_code:("HCY"+"KDQ")`. An unquoted space-separated list returns HTTP 500.
- No matches returns **HTTP 404** with `{"error":{"code":"NOT_FOUND"}}`; the connector treats that as an empty result.
- Paging: `limit` ≤ 1000, `skip` + `limit` ≤ 25 000. A query whose total reaches 25 000 is split (per code, or per owner for the owner pass).

| Endpoint | Search field | Total for MediTEC codes |
|---|---|---|
| `registrationlisting` | `products.product_code` | 2 627 |
| `udi` | `product_codes.code` | 23 436 |
| `510k` | `product_code` | 348 |
| `classification` | `product_code` | 18 |
| `registrationlisting` (owner pass) | `registration.owner_operator.owner_operator_number` | 133 957 for 1 181 owners |

## Fields read

**registrationlisting** (one record per listing):
- `registration.registration_number`, `registration.fei_number`, `registration.name`, `registration.city`, `registration.state_code`, `registration.iso_country_code`
- `registration.status_code` (`"1"` = active), `registration.reg_expiry_date_year`
- `registration.owner_operator.owner_operator_number`, `registration.owner_operator.firm_name`: the firm key
- `establishment_type[]`: strings below
- `products[].product_code`, `products[].created_date` (YYYY-MM-DD): first listing date per code
- `proprietary_name[]`

**udi**: `public_device_record_key` (record key), `company_name` (labeler, matched to a firm by name), `brand_name`, `labeler_duns_number`, `product_codes[].code`, `commercial_distribution_status`.

**510k**: `k_number` (record key), `applicant` (matched to a firm by name → `firm_identifiers.kind = 'k_applicant'`), `product_code`, `decision_date`.

**classification**: `product_code`, `device_name`, `device_class`, `medical_specialty_description` → `fda_product_codes`.

## Establishment types seen, and the tag each maps to

`v_firm_signals.buyer_type` reads tags, not raw strings; the mapping is in `lib/discovery/normalize.ts` (`establishmentTags`).

| openFDA string | Tag | buyer_type |
|---|---|---|
| Repack or Relabel Medical Device | Relabel, Repack | 1.0 |
| Develop Specifications But Do Not Manufacture At This Facility | Specification Developer | 1.0 |
| Foreign Private Label Distributor | Private Label Distributor | 1.0 |
| Manufacture Medical Device | Manufacture | 0.2 |
| Manufacture Medical Device for Another Party (Contract Manufacturer) | Contract Manufacture | 0.2 |
| Remanufacture Medical Device | Manufacture | 0.2 |
| Manufacture Device in the United States for Export Only | Manufacture | 0.2 |
| Export Device to the United States But Perform No Other Operation on Device | Foreign Exporter | 0.7 if no manufacture tag |
| Sterilize Medical Device for Another Party (Contract Sterilizer) | Sterilizer | 0.7 if no manufacture tag |
| Complaint File Establishment per 21 CFR 820.198 | Complaint File | 0.7 if no manufacture tag |
| Reprocess Single-Use Device | Reprocessor | 0.7 if no manufacture tag |

A firm with a 1.0 tag scores 1.0 even if it also manufactures (the view checks the 1.0 list first).

## Storage

Code-based registration and 510(k) loads are stored whole. The owner pass and UDI are trimmed to the fields above (`trimRegistration`, `trimUdi`): a full run is about 100 MB instead of 300 MB. The newest two loads per source are kept.

## MediTEC's own codes

From MediTEC's listing (owner/operator 9096299, FEI 3006389770, "Manufacture Medical Device for Another Party (Contract Manufacturer)"): BSR, BTQ, CCW, EME, FCZ, FGY, FTN, GBI, GDF, GES, HCY, HDQ, HFB, HHF, HHM, KDQ, LDE, LNW. Strengths default to 1.0 until MediTEC rates each code. MediTEC itself is excluded from scoring (`config.self`).
