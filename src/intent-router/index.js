/**
 * Intent Router — Bedrock Claude 3.5 Haiku (fast, low cost)
 * MG IT Solutions | AI Voice Agent POC
 *
 * Receives: transcript text + conversation history
 * Returns: classified intent + extracted entities
 * Target: <100ms for rule-based, <500ms for LLM fallback
 */

const {
  BedrockRuntimeClient,
  InvokeModelCommand,
} = require('@aws-sdk/client-bedrock-runtime');
const { DynamoDBClient, UpdateItemCommand } = require('@aws-sdk/client-dynamodb');
const { marshall } = require('@aws-sdk/util-dynamodb');

const bedrock = new BedrockRuntimeClient({ region: process.env.BEDROCK_REGION || 'eu-west-2' });
const dynamo = new DynamoDBClient({});

// Intent definitions with pattern matching for speed
const INTENT_PATTERNS = {
  payment_query: [
    /when.*(?:payment|due|pay)/i,
    /how.*(?:much.*owe|pay|payment)/i,
    /(?:next|upcoming).*payment/i,
    /payment.*date/i,
  ],
  balance_check: [
    /(?:check|see|what).*(?:balance|owe|outstanding)/i,
    /how.*much.*(?:left|remaining|owe)/i,
    /(?:account|balance).*(?:details?|summary|status)/i,
  ],
  payment_arrangement: [
    /(?:can't|cannot|struggling).*(?:pay|afford)/i,
    /(?:payment|repayment).*(?:plan|arrangement|schedule)/i,
    /(?:reduce|lower|smaller).*(?:payment|amount)/i,
    /financial.*(?:difficulty|hardship)/i,
    /more.*time.*(?:pay|payment)/i,
  ],
  dispute: [
    /(?:disagree|dispute|wrong|incorrect|error|mistake)/i,
    /(?:should not|shouldn't|don't owe).*(?:owe|this)/i,
    /(?:raise|open|log).*(?:dispute|complaint|issue)/i,
    /charge.*(?:wrong|incorrect|error)/i,
  ],
  human_transfer: [
    /(?:speak|talk).*(?:human|person|agent|someone|manager)/i,
    /(?:transfer|put me through)/i,
    /real person/i,
    /this is.*(?:ridiculous|unacceptable)/i,
  ],
  identity_verification: [
    /(?:verify|verification|confirm).*(?:identity|id|who)/i,
    /(?:date of birth|dob|postcode|last.*four|account number)/i,
  ],
};

const VALID_INTENTS = ['payment_query', 'balance_check', 'payment_arrangement', 'dispute', 'human_transfer', 'identity_verification', 'unknown'];

exports.handler = async (event) => {
  const { callSid, transcript, conversationHistory } = JSON.parse(event.body || '{}');

  if (!callSid || !transcript) {
    return { statusCode: 400, body: JSON.stringify({ error: 'callSid and transcript required' }) };
  }

  const startTime = Date.now();
  let intent = 'unknown';
  let entities = {};
  let confidence = 0;

  // Fast rule-based pass
  const ruleResult = classifyByRules(transcript);
  if (ruleResult.confidence >= 0.8) {
    intent = ruleResult.intent;
    confidence = ruleResult.confidence;
    entities = extractEntities(transcript, intent);
  } else {
    // LLM fallback for ambiguous input
    const llmResult = await classifyWithLLM(transcript, conversationHistory || []);
    intent = llmResult.intent;
    confidence = llmResult.confidence;
    entities = llmResult.entities || {};
  }

  // Update session with current intent
  await dynamo.send(new UpdateItemCommand({
    TableName: process.env.CALL_SESSIONS_TABLE,
    Key: marshall({ call_sid: callSid }),
    UpdateExpression: 'SET current_intent = :i, intent_confidence = :c, ADD intent_count :one',
    ExpressionAttributeValues: marshall({
      ':i': intent,
      ':c': confidence,
      ':one': 1,
    }),
  }));

  const latencyMs = Date.now() - startTime;
  console.log(JSON.stringify({ level: 'INFO', event: 'intent_classified', callSid, intent, confidence, latencyMs }));

  return {
    statusCode: 200,
    body: JSON.stringify({ intent, entities, confidence, latencyMs }),
  };
};

function classifyByRules(transcript) {
  let bestIntent = 'unknown';
  let bestScore = 0;
  let matchCount = 0;

  for (const [intent, patterns] of Object.entries(INTENT_PATTERNS)) {
    const matches = patterns.filter(p => p.test(transcript)).length;
    if (matches > 0) {
      const score = matches / patterns.length + (matches > 1 ? 0.2 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestIntent = intent;
        matchCount = matches;
      }
    }
  }

  return {
    intent: bestIntent,
    confidence: matchCount > 1 ? Math.min(0.95, bestScore) : bestScore * 0.6,
  };
}

async function classifyWithLLM(transcript, history) {
  const prompt = `Classify this customer service call transcript into exactly one intent.

INTENTS: payment_query, balance_check, payment_arrangement, dispute, human_transfer, identity_verification, unknown

TRANSCRIPT: "${transcript}"

RECENT CONTEXT: ${history.slice(-3).map(m => m.content).join(' | ') || 'none'}

Respond ONLY with valid JSON: {"intent": "<one of the intents>", "confidence": <0.0-1.0>, "entities": {"amount": null, "date": null, "reference": null}}`;

  try {
    const response = await bedrock.send(new InvokeModelCommand({
      modelId: 'anthropic.claude-3-haiku-20240307-v1:0',
      contentType: 'application/json',
      accept: 'application/json',
      body: JSON.stringify({
        anthropic_version: 'bedrock-2023-05-31',
        max_tokens: 100,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0,
      }),
    }));

    const result = JSON.parse(Buffer.from(response.body).toString());
    const parsed = JSON.parse(result.content[0].text);

    if (VALID_INTENTS.includes(parsed.intent)) {
      return parsed;
    }
    return { intent: 'unknown', confidence: 0.5, entities: {} };
  } catch (err) {
    console.error('Intent LLM error:', err.message);
    return { intent: 'unknown', confidence: 0.4, entities: {} };
  }
}

function extractEntities(transcript, intent) {
  const entities = {};
  const amountMatch = transcript.match(/£[\d,]+(?:\.\d{2})?/);
  if (amountMatch) entities.amount = amountMatch[0];
  const dateMatch = transcript.match(/\d{1,2}(?:st|nd|rd|th)?\s+(?:january|february|march|april|may|june|july|august|september|october|november|december)/i);
  if (dateMatch) entities.date = dateMatch[0];
  const refMatch = transcript.match(/\b[A-Z]{2,4}\d{6,12}\b/);
  if (refMatch) entities.reference = refMatch[0];
  return entities;
}
