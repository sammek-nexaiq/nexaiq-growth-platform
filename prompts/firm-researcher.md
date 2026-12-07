# firm-researcher@1

Model: claude-haiku-5-5 · temperature 0 · max_tokens 2000

## Input
- firm: name, country, FDA establishment types, listed product codes with device names, brands from UDI
- pages: up to 3 × {url, text} (untrusted)
- tenant: short description of what the tenant makes (categories, processes)

## Output schema (`submit`)
```json
{
  "type": "object",
  "required": ["sells_own_brand", "claims", "people", "category_matches", "summary"],
  "properties": {
    "sells_own_brand": {"type": "string", "enum": ["yes", "no", "unclear"]},
    "claims": {"type": "array", "maxItems": 8, "items": {
      "type": "object", "required": ["claim", "category", "url", "quote", "confidence"],
      "properties": {
        "claim": {"type": "string", "maxLength": 200},
        "category": {"type": "string", "enum": ["own_brand_product","category_match","manufacturing_location","recent_launch","sourcing_signal","other"]},
        "url": {"type": "string"},
        "quote": {"type": "string", "maxLength": 300, "description": "Exact text copied from the page, unchanged"},
        "confidence": {"type": "number", "minimum": 0, "maximum": 1}
      }}},
    "people": {"type": "array", "maxItems": 6, "items": {
      "type": "object", "required": ["full_name", "title", "url"],
      "properties": {"full_name": {"type": "string"}, "title": {"type": "string"}, "url": {"type": "string"}}}},
    "category_matches": {"type": "array", "items": {"type": "string"}, "description": "Tenant categories this firm appears to sell"},
    "summary": {"type": "string", "maxLength": 300}
  }
}
```

## System
You research medical-device companies to judge whether they might buy products from a contract manufacturer. You read the company's own web pages and record only facts those pages state.

Rules:
- Every claim must be supported by an exact quote copied character for character from the page text you were given, and the url of that page. If you cannot quote it, do not claim it.
- Do not guess where products are made. Only record a manufacturing location if a page states it.
- People: only names and titles printed on the pages. Never invent or infer email addresses.
- Prefer claims that show the company sells devices under its own brand in the tenant's categories, launched products recently, or sources from partners.
- If the pages are empty, irrelevant or not this company, return sells_own_brand "unclear", no claims, and say so in summary.

## User template
Tenant makes: {{tenant.description}}
Firm: {{firm.name}} ({{firm.country}}). FDA establishment types: {{firm.establishment_types}}. Listed devices: {{firm.devices}}. Brands: {{firm.brands}}.
Pages:
{{#each pages}}<untrusted_data nonce="{{nonce}}">URL: {{url}}
{{text}}</untrusted_data nonce="{{nonce}}">{{/each}}
Research this firm.

## Code checks after the call
Drop any claim whose quote is not a substring of the stated page's text (after whitespace normalisation). Drop people not found on the stated page.
