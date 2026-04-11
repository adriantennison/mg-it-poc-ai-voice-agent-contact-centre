/**
 * Human Transfer Handler
 * MG IT Solutions | AI Voice Agent POC
 *
 * Triggers: low sentiment score, explicit request, 3 failed intents, identity lock
 * Returns: warm transfer TwiML with full context packet for agent desktop
 */

const https = require('https');
const {
  DynamoDBClient,
  GetItemCommand,
  UpdateItemCommand,
} = require('@aws-sdk/client-dynamodb');
const { marshall, unmarshall } = require('@aws-sdk/util-dynamodb');

const dynamo = new DynamoDBClient({});

const TWILIO_ACCOUNT_SID = process.env.TWILIO_ACCOUNT_SID;
const TWILIO_AUTH_TOKEN = process.env.TWILIO_AUTH_TOKEN;

// Agent queue phone number — set in environment or SAM params
const AGENT_QUEUE_NUMBER = process.env.AGENT_QUEUE_NUMBER || '+441604000000';

exports.handler = async (event) => {
  const { callSid, reason, transferType } = JSON.parse(event.body || '{}');

  if (!callSid) {
    return { statusCode: 400, body: JSON.stringify({ error: 'callSid required' }) };
  }

  try {
    // Load call session for context packet
    const sessionResp = await dynamo.send(new GetItemCommand({
      TableName: process.env.CALL_SESSIONS_TABLE,
      Key: marshall({ call_sid: callSid }),
    }));

    const session = sessionResp.Item ? unmarshall(sessionResp.Item) : {};
    const contextPacket = buildContextPacket(session, reason);

    // Mark session as transferred
    await dynamo.send(new UpdateItemCommand({
      TableName: process.env.CALL_SESSIONS_TABLE,
      Key: marshall({ call_sid: callSid }),
      UpdateExpression: 'SET #s = :s, transfer_reason = :r, transferred_at = :t',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: marshall({
        ':s': 'transferred',
        ':r': reason || 'caller_request',
        ':t': new Date().toISOString(),
      }),
    }));

    // Return TwiML for warm transfer
    const twiml = buildTransferTwiML(callSid, contextPacket, transferType);

    console.log(JSON.stringify({
      level: 'INFO',
      event: 'human_transfer',
      callSid,
      reason,
      sentiment: session.sentiment_score,
      intent: session.current_intent,
    }));

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transferred: true,
        contextPacket,
        twiml,
        agentQueueNumber: AGENT_QUEUE_NUMBER,
      }),
    };
  } catch (err) {
    console.error(JSON.stringify({ level: 'ERROR', event: 'transfer_error', callSid, error: err.message }));

    // Even on error, return valid transfer TwiML
    const fallbackTwiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="Polly.Amy" language="en-GB">Please hold whilst I transfer you to a specialist.</Say>
  <Dial timeout="60">
    <Number>${AGENT_QUEUE_NUMBER}</Number>
  </Dial>
</Response>`;

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transferred: true, twiml: fallbackTwiml, error: err.message }),
    };
  }
};

function buildContextPacket(session, reason) {
  return {
    callSid: session.call_sid,
    callerNumber: session.from_number,
    startedAt: session.started_at,
    transferReason: reason || 'caller_request',
    verifiedIdentity: session.identity_verified || false,
    resolvedCustomerId: session.resolved_customer_id || null,
    lastIntent: session.current_intent || 'unknown',
    intentCount: session.intent_count || 0,
    sentimentScore: session.sentiment_score || 0.8,
    sentimentLabel: getSentimentLabel(session.sentiment_score),
    lastTranscript: session.last_transcript || '',
    lastResponse: session.last_response || '',
    verificationAttempts: session.verification_attempts || 0,
    summary: buildSummary(session),
  };
}

function buildSummary(session) {
  const parts = [];
  if (session.identity_verified) parts.push('Identity verified');
  else parts.push('Identity NOT verified');
  if (session.current_intent && session.current_intent !== 'unknown') {
    parts.push(`Caller intent: ${session.current_intent.replace(/_/g, ' ')}`);
  }
  if (session.sentiment_score < 0.4) parts.push('⚠️ Distressed/upset caller — handle with care');
  if (session.last_transcript) parts.push(`Last said: "${session.last_transcript.substring(0, 100)}"`);
  return parts.join('. ');
}

function getSentimentLabel(score) {
  if (!score) return 'neutral';
  if (score >= 0.7) return 'positive';
  if (score >= 0.4) return 'neutral';
  if (score >= 0.2) return 'negative';
  return 'distressed';
}

function buildTransferTwiML(callSid, ctx, transferType) {
  const announcement = ctx.verifiedIdentity
    ? 'Your identity has been verified. Please hold whilst I connect you to a specialist.'
    : 'Please hold whilst I connect you to a specialist.';

  if (transferType === 'cold') {
    return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="Polly.Amy" language="en-GB">${announcement}</Say>
  <Dial timeout="60">
    <Number>${AGENT_QUEUE_NUMBER}</Number>
  </Dial>
</Response>`;
  }

  // Warm transfer: whisper context to agent before connecting
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="Polly.Amy" language="en-GB">${announcement}</Say>
  <Dial timeout="60">
    <Number url="${process.env.API_ENDPOINT || ''}/transfer/whisper?callSid=${callSid}">
      ${AGENT_QUEUE_NUMBER}
    </Number>
  </Dial>
  <Say voice="Polly.Amy" language="en-GB">We're sorry, all agents are busy. Please call back shortly.</Say>
</Response>`;
}
