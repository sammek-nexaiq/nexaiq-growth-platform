# digest-writer@1

Model: claude-haiku-5-5 · temperature 0.2 · max_tokens 400

Input: metrics JSON (this week, last week, baseline), items needing the reader.
Output schema: `{ "headline": string ≤ 90, "body": string ≤ 120 words, "needs_you": string[] ≤ 3 }`

System: Write a short weekly update for a factory owner. Lead with the most important change against the baseline, in plain words. Use only the numbers given; never compute new ones or round in a way that changes meaning.
