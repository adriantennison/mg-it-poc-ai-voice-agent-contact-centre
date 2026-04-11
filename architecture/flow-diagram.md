# AI Voice Agent — Call Flow Architecture

## Sequence Diagram

```mermaid
sequenceDiagram
    participant Caller
    participant Twilio
    participant API as API Gateway
    participant IC as Inbound Call Handler
    participant STT as STT Processor<br/>(Deepgram)
    participant IR as Intent Router
    participant IV as Identity Verifier
    participant LLM as LLM Orchestrator<br/>(Bedrock Claude)
    participant TTS as TTS Synthesiser<br/>(ElevenLabs)
    participant DB as DynamoDB
    participant S3 as S3 Transcripts

    Caller->>Twilio: Dials number
    Twilio->>IC: POST /call/inbound (webhook)
    IC->>DB: Create call session
    IC-->>Twilio: TwiML: announce recording + start media stream

    loop Voice Conversation
        Caller->>Twilio: Speaks
        Twilio->>STT: Audio chunks (WebSocket)
        STT-->>IR: Transcript + confidence

        alt Identity not yet verified
            IR->>IV: Verify DOB + postcode + last-4
            IV->>DB: Check credentials (max 3 attempts)
            IV-->>LLM: Verification result
        else Identity verified
            IR-->>LLM: Intent + entities
        end

        LLM->>DB: Get conversation history
        LLM->>Bedrock: Claude 3.5 Sonnet inference
        Bedrock-->>LLM: Response text
        LLM-->>TTS: Response text

        TTS->>ElevenLabs: TTS synthesis request
        ElevenLabs-->>TTS: Audio bytes (<300ms)
        TTS-->>Twilio: Audio stream

        Twilio->>Caller: Plays response

        alt Negative sentiment or explicit request
            LLM->>HT: Trigger human transfer
            HT->>DB: Package call context
            HT-->>Twilio: Warm transfer + context packet
        end
    end

    Caller->>Twilio: Hangs up
    Twilio->>CR: POST /call/record
    CR->>S3: Store encrypted transcript (AES-256, 90-day TTL)
    CR->>DB: Update session: status=completed
```

## Latency Budget

| Step | Target | Max |
|------|--------|-----|
| STT (Deepgram Nova-3) | 150ms | 250ms |
| Intent classification | 50ms | 100ms |
| LLM inference (Claude) | 250ms | 400ms |
| TTS synthesis (ElevenLabs) | 200ms | 300ms |
| Audio delivery (Twilio) | 100ms | 150ms |
| **Total round-trip** | **750ms** | **1,200ms** |

Target: <800ms 95th percentile for natural conversation flow.

## Compliance Architecture

```
┌─────────────────────────────────────────────────────┐
│                 COMPLIANCE LAYER                     │
│                                                     │
│  ┌─────────────┐  ┌──────────────┐  ┌────────────┐ │
│  │  Recording  │  │   PCI DSS    │  │   GDPR     │ │
│  │  Disclosure │  │  DTMF-only   │  │  90-day    │ │
│  │  at outset  │  │  card input  │  │  retention │ │
│  └─────────────┘  └──────────────┘  └────────────┘ │
│                                                     │
│  ┌─────────────────────────────────────────────┐   │
│  │         FCA Consumer Duty Controls           │   │
│  │  • Max 3 verification attempts before lock  │   │
│  │  • Distress keywords → immediate human tx   │   │
│  │  • No pressure tactics in LLM system prompt │   │
│  │  • Every transfer has full context packet   │   │
│  └─────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────┘
```
