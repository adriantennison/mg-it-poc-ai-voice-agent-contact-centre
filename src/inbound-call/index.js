/**
 * Inbound Call Handler — Twilio Webhook
 * MG IT Solutions | AI Voice Agent POC
 *
 * Receives Twilio inbound call webhook
 * Creates session in DynamoDB
 * Returns TwiML: announce recording + start media stream for real-time STT
 */

const { DynamoDBClient, PutItemCommand } = require('@aws-sdk/client-dynamodb');
const { marshall } = require('@aws-sdk/util-dynamodb');

const dynamo = new DynamoDBClient({});

const WEBSOCKET_ENDPOINT = process.env.WEBSOCKET_ENDPOINT; // API Gateway WebSocket URL
const API_ENDPOINT = process.env.API_ENDPOINT; // REST API base URL

exports.handler = async (event) => {
  const body = parseFormBody(event.body || '');
  const callSid = body.CallSid;
  const from = body.From;
  const to = body.To;

  if (!callSid) {
    return { statusCode: 400, body: 'Missing CallSid' };
  }

  // Create call session
  const sessionItem = {
    call_sid: callSid,
    from_number: from,
    to_number: to,
    status: 'active',
    identity_verified: false,
    intent_count: 0,
    conversation_history: [],
    sentiment_score: 0.8,
    started_at: new Date().toISOString(),
    ttl: Math.floor(Date.now() / 1000) + 86400, // 24h TTL
  };

  await dynamo.send(new PutItemCommand({
    TableName: process.env.CALL_SESSIONS_TABLE,
    Item: marshall(sessionItem),
  }));

  console.log(JSON.stringify({ level: 'INFO', event: 'call_inbound', callSid, from }));

  // Return TwiML: announce recording, then connect to media stream
  const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="Polly.Amy" language="en-GB">
    This call may be recorded for training and compliance purposes.
    Please hold whilst I connect you.
  </Say>
  <Connect>
    <Stream url="${WEBSOCKET_ENDPOINT || 'wss://placeholder.execute-api.eu-west-2.amazonaws.com/prod'}" track="inbound_track">
      <Parameter name="callSid" value="${callSid}" />
      <Parameter name="apiEndpoint" value="${API_ENDPOINT || ''}" />
    </Stream>
  </Connect>
  <Say voice="Polly.Amy" language="en-GB">
    Thank you for calling. How can I help you today?
  </Say>
</Response>`;

  return {
    statusCode: 200,
    headers: { 'Content-Type': 'text/xml' },
    body: twiml,
  };
};

function parseFormBody(body) {
  const result = {};
  body.split('&').forEach(pair => {
    const [key, value] = pair.split('=');
    if (key) result[decodeURIComponent(key)] = decodeURIComponent(value || '');
  });
  return result;
}
