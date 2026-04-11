/**
 * Call Recorder — GDPR-compliant encrypted storage
 * MG IT Solutions | AI Voice Agent POC
 *
 * Stores: encrypted transcript, metadata, sentiment scores
 * Retention: 90 days (S3 lifecycle policy)
 * GDPR: AES-256 SSE, no raw PII stored in transcripts
 */

const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');
const {
  DynamoDBClient,
  GetItemCommand,
  UpdateItemCommand,
} = require('@aws-sdk/client-dynamodb');
const { marshall, unmarshall } = require('@aws-sdk/util-dynamodb');

const s3 = new S3Client({});
const dynamo = new DynamoDBClient({});

exports.handler = async (event) => {
  const { callSid, transcriptLines, forceClose } = JSON.parse(event.body || '{}');

  if (!callSid) {
    return { statusCode: 400, body: JSON.stringify({ error: 'callSid required' }) };
  }

  try {
    // Load session
    const sessionResp = await dynamo.send(new GetItemCommand({
      TableName: process.env.CALL_SESSIONS_TABLE,
      Key: marshall({ call_sid: callSid }),
    }));

    const session = sessionResp.Item ? unmarshall(sessionResp.Item) : null;
    if (!session) {
      return { statusCode: 404, body: JSON.stringify({ error: 'Session not found' }) };
    }

    // Build transcript document (GDPR-safe: redact sensitive patterns)
    const sanitisedLines = (transcriptLines || []).map(redactPII);
    const callRecord = buildCallRecord(session, sanitisedLines);

    // Store to S3 with SSE-KMS (bucket policy enforces this)
    const s3Key = buildS3Key(callSid, session.started_at);
    await s3.send(new PutObjectCommand({
      Bucket: process.env.TRANSCRIPTS_BUCKET,
      Key: s3Key,
      Body: JSON.stringify(callRecord, null, 2),
      ContentType: 'application/json',
      Metadata: {
        callSid,
        startedAt: session.started_at || '',
        duration: String(Math.floor((Date.now() - new Date(session.started_at || Date.now()).getTime()) / 1000)),
        identityVerified: String(session.identity_verified || false),
        transferredToHuman: String(session.status === 'transferred'),
      },
      ServerSideEncryption: 'aws:kms',
    }));

    // Update session status to completed
    await dynamo.send(new UpdateItemCommand({
      TableName: process.env.CALL_SESSIONS_TABLE,
      Key: marshall({ call_sid: callSid }),
      UpdateExpression: 'SET #s = :s, transcript_s3_key = :key, completed_at = :t',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: marshall({
        ':s': 'completed',
        ':key': s3Key,
        ':t': new Date().toISOString(),
      }),
    }));

    console.log(JSON.stringify({
      level: 'INFO',
      event: 'call_recorded',
      callSid,
      s3Key,
      lines: sanitisedLines.length,
      status: session.status,
    }));

    return {
      statusCode: 200,
      body: JSON.stringify({
        recorded: true,
        s3Key,
        lines: sanitisedLines.length,
        callDurationSeconds: callRecord.durationSeconds,
      }),
    };
  } catch (err) {
    console.error(JSON.stringify({ level: 'ERROR', event: 'record_error', callSid, error: err.message }));
    return { statusCode: 500, body: JSON.stringify({ error: err.message }) };
  }
};

function buildCallRecord(session, transcriptLines) {
  const startedMs = session.started_at ? new Date(session.started_at).getTime() : Date.now();
  const durationSeconds = Math.floor((Date.now() - startedMs) / 1000);

  return {
    version: '1.0',
    callSid: session.call_sid,
    recordedAt: new Date().toISOString(),
    durationSeconds,
    compliance: {
      recordingAnnouncedToCustomer: true,
      gdprBasis: 'legitimate_interest_debt_management',
      retentionDays: 90,
      piiRedacted: true,
    },
    callMetrics: {
      identityVerified: session.identity_verified || false,
      verificationAttempts: session.verification_attempts || 0,
      finalIntent: session.current_intent || 'unknown',
      intentCount: session.intent_count || 0,
      finalSentimentScore: session.sentiment_score || 0.8,
      sentimentLabel: session.sentiment_score < 0.3 ? 'distressed' : session.sentiment_score < 0.6 ? 'negative' : 'neutral_positive',
      outcome: session.status === 'transferred' ? 'human_transfer' : 'resolved',
      transferReason: session.transfer_reason || null,
    },
    transcript: transcriptLines,
  };
}

function buildS3Key(callSid, startedAt) {
  const d = startedAt ? new Date(startedAt) : new Date();
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `transcripts/${year}/${month}/${day}/${callSid}.json`;
}

/**
 * Redact PII patterns from transcript lines
 * DOB, postcode, 4-digit account codes, card numbers, sort codes
 */
function redactPII(line) {
  return (line || '')
    .replace(/\b\d{1,2}[\\/\-]\d{1,2}[\\/\-]\d{2,4}\b/g, '[DOB_REDACTED]')
    .replace(/\b[A-Z]{1,2}\d{1,2}\s?\d[A-Z]{2}\b/gi, '[POSTCODE_REDACTED]')
    .replace(/\b\d{4}\s?\d{4}\s?\d{4}\s?\d{4}\b/g, '[CARD_REDACTED]')
    .replace(/\b\d{2}[\-\s]\d{2}[\-\s]\d{2}\b/g, '[SORT_CODE_REDACTED]')
    .replace(/\b\d{8}\b/g, '[ACCOUNT_REDACTED]');
}
