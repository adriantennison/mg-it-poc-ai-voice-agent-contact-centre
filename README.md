# AI Voice Agent — UK Contact Centre POC

**MG IT Solutions | Proof of Concept**  
**Stack:** Deepgram STT → Claude 3.5 Sonnet LLM → ElevenLabs TTS → Twilio Voice  
**Cost:** ~£85-220/month (100-500 concurrent calls)

## Architecture
```
Inbound Call (PSTN) → Twilio Voice → WebSocket Stream
    → Lambda: STT Processor (Deepgram Nova-3)
    → Lambda: Intent Router (payment_query | balance_check | dispute | human_transfer)
    → Lambda: LLM Orchestrator (Bedrock Claude 3.5 Sonnet)
    → Lambda: TTS Synthesiser (ElevenLabs)
    → Lambda: Response Sender → Twilio Media Stream
    → DynamoDB: Call Session Store
    → S3: Encrypted Call Transcripts (GDPR/AES-256)
```

## Performance Targets
| Metric | Target |
|--------|--------|
| Round-trip latency | <800ms |
| STT accuracy (UK English) | >97% |
| Intent classification accuracy | >95% |
| First-call resolution | >70% |
| Calls handled autonomously | >65% |

## Compliance (UK)
- **GDPR Art.13/14:** System announces call recording at outset
- **FCA Consumer Duty:** No pressure tactics, clear escalation path
- **PCI DSS:** DTMF-collected card data, never in transcripts
- **ICO call recording:** AES-256 encrypted, 90-day TTL
- **Vulnerable customer detection:** Sentiment scoring, auto-escalate

## Intent Classification
- `payment_query` — balance, due date, payment method
- `balance_check` — account summary, payment history
- `dispute_open` — raise dispute, log reference
- `payment_arrangement` — agree repayment plan
- `human_transfer` — sentiment-triggered or explicit request
- `identity_verification` — DOB + postcode + last 4 digits

## Tests
- `tests/identity-verifier.test.js`
- `tests/inbound-call.test.js`
- `tests/llm-orchestrator.test.js`

## Deployment
```bash
npm install
sam build
sam deploy --guided --stack-name ai-voice-agent --region eu-west-2
```

---
*Built by MG IT Solutions — AI & Cloud Services, Northampton, UK*
