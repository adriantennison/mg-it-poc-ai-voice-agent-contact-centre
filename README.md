# AI Voice Agent — UK Contact Centre POC

**MG IT Solutions | Proof of Concept**  
**Target:** UK contact centre operators (debt management, payments, customer services)  
**Stack:** Deepgram STT → Claude 3.5 Sonnet LLM → ElevenLabs TTS → Twilio Voice  
**Cloud:** AWS Lambda ARM64 + API Gateway + DynamoDB + S3 + CloudWatch  
**Cost:** ~£85-220/month (100-500 concurrent calls)

## Architecture Overview

Inbound Call (PSTN) → Twilio Voice SDK → WebSocket Stream →
Lambda: STT Processor → Lambda: Intent Router → Lambda: LLM Orchestrator →
Lambda: TTS Synthesiser → Lambda: Response Sender → Twilio Media Stream

Data stores: DynamoDB call session store, encrypted transcripts in S3, metrics in CloudWatch.

## Key Features
- Real-time UK English transcription
- Intent classification for payment_query, balance_check, dispute_open, payment_arrangement, human_transfer, identity_verification
- Warm human transfer with full context packet
- GDPR, FCA Consumer Duty, PCI DSS-aware call handling
- Encrypted transcript storage and audit-friendly logging

## Performance Targets
| Metric | Target | Industry Avg |
|--------|--------|-------------|
| Round-trip latency | <800ms | 1,200ms |
| STT accuracy (UK English) | >97% | 91% |
| Intent classification accuracy | >95% | 85% |
| First-call resolution | >70% | 55% |
| Calls handled autonomously | >65% | 20% |

## Cost Model
| Volume | Lambda | Deepgram | ElevenLabs | Twilio | DynamoDB | Total/mo |
|--------|--------|----------|------------|--------|----------|----------|
| 100 calls/day | £15 | £12 | £18 | £25 | £5 | £75 |
| 500 calls/day | £35 | £55 | £80 | £110 | £12 | £292 |
| 2,000 calls/day | £80 | £210 | £300 | £420 | £30 | £1,040 |

## Delivery Phases
- Phase 1, MVP: inbound payment enquiry, identity verification, balance check, human transfer, encrypted transcript storage
- Phase 2, full deployment: disputes, payment plans, CRM integration, sentiment analysis, compliance dashboard, load testing

## Files in this POC
- `template.yaml` — AWS SAM infrastructure
- `src/` — Lambda handlers for the voice pipeline
- `tests/` — Jest unit tests for critical flows
- `prompts/` — system and payment prompts
- `architecture/flow-diagram.md` — sequence diagram

## Setup
```bash
npm install
sam build
sam deploy --guided --stack-name ai-voice-agent --region eu-west-2
```

## Notes
- No hardcoded secrets
- Includes `.env.example` and `.gitignore`
- Built by MG IT Solutions
