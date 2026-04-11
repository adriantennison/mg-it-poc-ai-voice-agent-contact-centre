/**
 * LLM Orchestrator — Bedrock Claude 3.5 Sonnet
 * MG IT Solutions | AI Voice Agent POC
 *
 * Receives: intent + customer context + conversation history
 * Returns: natural language response (FCA-compliant)
 * Target: <300ms for cached/simple queries
 */

const {
  BedrockRuntimeClient,
  InvokeModelCommand,
} = require('@aws-sdk/client-bedrock-runtime');
const { DynamoDBClient, UpdateItemCommand } = require('@aws-sdk/client-dynamodb');
const { marshall } = require('@aws-sdk/util-dynamodb');

const bedrock = new BedrockRuntimeClient({ region: process.env.BEDROCK_REGION || 'eu-west-2' });
const dynamo = new DynamoDBClient({});

const SYSTEM_PROMPT = `You are an AI voice agent for a UK contact centre handling customer payment enquiries.

PERSONA: Professional, empathetic, calm. Speak in clear British English. Keep responses concise — 1-3 sentences maximum for voice delivery.

COMPLIANCE (non-negotiable):
- Never pressure customers. FCA Consumer Duty applies.
- Financial hardship/stress mentioned → express empathy, offer human transfer immediately.
- Never quote interest rates or legal advice.
- Always verify identity before sharing account data.
- Out of scope → "Let me transfer you to a specialist."

CALL FLOW: Greet → Verify identity → Handle intent → Offer escalation if needed.`;

exports.handler = async (event) => {
  const { callSid, intent, entities, customerContext, conversationHistory } = JSON.parse(event.body || '{}');

  if (!callSid || !intent) {
    return { statusCode: 400, body: JSON.stringify({ error: 'callSid and intent required' }) };
  }

  try {
    const startTime = Date.now();

    const contextNote = buildContextNote(intent, customerContext || {});
    const messages = [
      ...(conversationHistory || []).slice(-8),
      { role: 'user', content: `[Intent: ${intent}] [Entities: ${JSON.stringify(entities || {})}] ${contextNote}` },
    ];

    const bedrockResponse = await bedrock.send(new InvokeModelCommand({
      modelId: process.env.BEDROCK_MODEL_ID || 'anthropic.claude-3-5-sonnet-20241022-v2:0',
      contentType: 'application/json',
      accept: 'application/json',
      body: JSON.stringify({
        anthropic_version: 'bedrock-2023-05-31',
        max_tokens: 150,
        system: SYSTEM_PROMPT,
        messages,
        temperature: 0.3,
      }),
    }));

    const result = JSON.parse(Buffer.from(bedrockResponse.body).toString());
    const responseText = result.content[0].text;
    const latencyMs = Date.now() - startTime;

    const sentimentScore = detectSentiment(conversationHistory, customerContext?.transcript);
    const requiresHumanTransfer = sentimentScore < 0.3 || intent === 'human_transfer';

    // Update session
    await dynamo.send(new UpdateItemCommand({
      TableName: process.env.CALL_SESSIONS_TABLE,
      Key: marshall({ call_sid: callSid }),
      UpdateExpression: 'SET last_response = :resp, sentiment_score = :sentiment, llm_latency_ms = :latency',
      ExpressionAttributeValues: marshall({
        ':resp': responseText,
        ':sentiment': sentimentScore,
        ':latency': latencyMs,
      }),
    }));

    console.log(JSON.stringify({ level: 'INFO', callSid, intent, latencyMs, sentimentScore, requiresHumanTransfer }));

    return {
      statusCode: 200,
      body: JSON.stringify({ responseText, requiresHumanTransfer, sentimentScore, latencyMs }),
    };

  } catch (err) {
    console.error('LLM orchestrator error:', err.message);
    return {
      statusCode: 500,
      body: JSON.stringify({
        responseText: "I'm having a technical difficulty. Let me transfer you to a specialist now.",
        requiresHumanTransfer: true,
      }),
    };
  }
};

function buildContextNote(intent, ctx) {
  const map = {
    payment_query: `Balance: £${ctx.balance || '?'}. Next payment due: ${ctx.nextDueDate || '?'}.`,
    balance_check: `Outstanding: £${ctx.balance || '?'}. Last payment: £${ctx.lastPayment || '?'} on ${ctx.lastPaymentDate || '?'}.`,
    payment_arrangement: `Balance: £${ctx.balance || '?'}. Offer 3/6/12 month plans. Min monthly: £${ctx.minMonthly || '25'}.`,
    dispute: 'Log dispute reference. Process takes 3-5 working days. Customer receives written confirmation.',
    human_transfer: 'Warmly hand off. Pass call summary to agent.',
  };
  return map[intent] || '';
}

function detectSentiment(history, latestTranscript) {
  const text = [...(history || []).map(m => m.content || ''), latestTranscript || ''].join(' ').toLowerCase();
  const distress = ['can\'t afford', 'losing my home', 'mental health', 'desperate', 'suicidal'];
  const negative = ['angry', 'disgusting', 'useless', 'terrible', 'complaint', 'wrong'];
  if (distress.some(kw => text.includes(kw))) return 0.1;
  const negCount = negative.filter(kw => text.includes(kw)).length;
  if (negCount >= 3) return 0.25;
  if (negCount >= 1) return 0.5;
  return 0.8;
}
