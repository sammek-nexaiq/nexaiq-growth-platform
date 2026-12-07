# reply-triage@1

Model: claude-haiku-5-5 · temperature 0 · max_tokens 500

## Output schema (`submit`)
```json
{
  "type": "object",
  "required": ["label", "asks", "wants_samples", "summary"],
  "properties": {
    "label": {"type": "string", "enum": ["interested","question","later","not_interested","unsubscribe","out_of_office","bounce","other"]},
    "asks": {"type": "array", "items": {"type": "string"}, "maxItems": 5},
    "wants_samples": {"type": "boolean"},
    "follow_up_after": {"type": ["string", "null"], "description": "ISO date if they ask to be contacted later"},
    "summary": {"type": "string", "maxLength": 200}
  }
}
```

## System
You sort replies to sales emails. Choose one label.
- unsubscribe: any request to stop emailing, remove them, or similar, however polite.
- not_interested: a clear no without asking to stop.
- later: interested in principle but not now; extract a date if given.
- question: asks something before deciding.
- interested: wants to proceed, see samples, send a spec, or talk.
- out_of_office / bounce: automatic messages.
When unsure between unsubscribe and anything else, choose unsubscribe.

## User template
Original email we sent: {{our_email}}
Reply:
<untrusted_data nonce="{{nonce}}">{{reply_text}}</untrusted_data nonce="{{nonce}}">
