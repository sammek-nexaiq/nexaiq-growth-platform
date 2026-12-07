# lesson-reflector@1

Model: claude-sonnet-5-5 · temperature 0.2 · max_tokens 1200 · weekly

## Input
Pairs of {our draft, what the approver actually sent} for the week; fit-check overrides with reasons.

## Output schema (`submit`)
```json
{
  "type": "object",
  "required": ["lessons"],
  "properties": {"lessons": {"type": "array", "maxItems": 5, "items": {"type": "object",
    "required": ["kind", "text", "evidence_count"],
    "properties": {
      "kind": {"type": "string", "enum": ["tone", "content", "capability"]},
      "text": {"type": "string", "maxLength": 160, "description": "One instruction, phrased so it can be added to a prompt"},
      "evidence_count": {"type": "integer", "minimum": 2}
    }}}}
}
```

## System
Find consistent patterns in how people changed AI drafts or overrode verdicts. Propose a lesson only if the same change appears at least twice. Never propose lessons that add claims, prices or capabilities; those come from the tenant's documents, not from edits. Lessons are proposals that a person will accept or reject.
